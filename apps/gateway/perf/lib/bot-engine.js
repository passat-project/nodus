/* global __ENV, __VU */
import ws from 'k6/ws';
import http from 'k6/http';
import { Counter, Trend, Gauge } from 'k6/metrics';

/**
 * Общий движок бота-сотрудника для k6-профилей #117 / #473 / #1432: один WS-сеанс
 * (engine.io v4 фрейминг Socket.IO — auth в payload "40{...}", ping "2"/pong
 * "3"), подписка на свою команду и общий канал, пейсинг операций с джиттером
 * (отправка 55% / typing 15% / read-watermark 15% / реакция 10% / пауза 5%).
 *
 * Поддерживает два режима адресации:
 * - прямой (`API`, `GW`) — обратная совместимость с #117/#473;
 * - продовый путь через обратный прокси (`BASE_URL=https://nodus.passatproekt.by` или
 *   `BASE_URL=https://127.0.0.1` + `HOST_HEADER=nodus.passatproekt.by` — Caddy → Nginx → API/Gateway).
 *
 * Реактивный режим (`reactiveRefetch: true`, #1432): при входящем `chat.message_sent`,
 * `notification.dispatch_requested` и при переподключении сокета бот с реалистичным
 * батчингом/джиттером дергает клиентские read-эндпоинты (`/chat/conversations/unread-summary`,
 * `/notifications/summary`, `/tasks/counters`, `/letters/counters`), как настоящий SPA.
 */

const RAW_BASE_URL = (__ENV.BASE_URL ?? '').replace(/\/+$/, '');
export const API = __ENV.API ?? (RAW_BASE_URL || 'http://host.docker.internal:3001');
export const GW =
  __ENV.GW ??
  (RAW_BASE_URL ? RAW_BASE_URL.replace(/^http(s?):/, 'ws$1:') : 'ws://host.docker.internal:3002');
export const HOST_HEADER = __ENV.HOST_HEADER ?? '';

export const metrics = {
  delivery: new Trend('chat_delivery_ms', true),
  connectMs: new Trend('ws_connect_ms', true),
  live: new Gauge('ws_live_sockets'),
  missed: new Counter('chat_missed_events'),
  sendFail: new Counter('chat_send_failures'),
  opFail: new Counter('chat_op_failures'),
  disconnects: new Counter('ws_disconnects'),
  eventsRx: new Counter('ws_events_rx'),
  typingRx: new Counter('ws_typing_rx'),
  connectErrors: new Counter('ws_connect_errors'),
  failedAttempts: new Counter('ws_failed_attempts'),
  reconnects: new Counter('ws_reconnects'),
  reactiveRefetchMs: new Trend('ws_reactive_refetch_ms', true),
  reactiveRefetchFail: new Counter('ws_reactive_refetch_failures'),
};

const EMOJIS = ['👍', '🔥', '❤️', '🎯', '💪'];

/** Пул реалистичных рабочих сообщений (~85–130 знаков) для честной нагрузки FTS и векторов чата (#473). */
const REALISTIC_MESSAGES = [
  'Согласовали с ГИПом толщину теплоизоляции трубопроводов котельной, обновили спецификацию ОВиК и передали сметчикам.',
  'По корпусу Б проверили пересечения воздуховодов с кабельными лотками в Navisworks, осталось закрыть два замечания КЖ.',
  'Поставщик электрооборудования подтвердил отгрузку резервного дизель-генератора и шкафов АВР на следующей неделе.',
  'Проверили ведомость объёмов работ по разделу ЭОМ, масса металлоконструкций временных эстакад скорректирована по замечанию экспертизы.',
  'Заказчик прислал технические вопросы по интеграции системы учёта электроэнергии АСУЭ и диспетчеризации подстанции.',
  'Выполнили расчёт марки бетона фундаментной плиты с учётом агрессивных грунтовых вод, прикладываем пояснительную записку.',
  'На совещании утвердили график выдачи рабочей документации по разделу ВК и сроки согласования трасс наружных сетей.',
  'Инженеры ПТО проверили акты скрытых работ и исполнительные схемы монтажа венткамеры, замечаний по пожарной безопасности нет.',
];

/** Формирует текст сообщения бота: реалистичный рабочий абзац при realisticText или короткий маркер. */
function buildMessageText(seq, realisticText) {
  if (!realisticText) return `k6 VU-${seq} ${Date.now()}`;
  const phrase = REALISTIC_MESSAGES[(seq + __VU) % REALISTIC_MESSAGES.length];
  return `${phrase} [k6-${__VU}-${seq}]`;
}

/** Базовые HTTP-заголовки с Bearer-токеном и опциональным Host (для прогона через локальный Caddy). */
export function buildAuthHeaders(bot, extra = {}) {
  const h = {
    authorization: `Bearer ${bot.token}`,
    ...extra,
  };
  if (HOST_HEADER) h.Host = HOST_HEADER;
  return h;
}

/** Заголовки мутирующего HTTP-запроса (JSON + Idempotency-Key + Host). */
export function buildJsonHeaders(bot) {
  return buildAuthHeaders(bot, {
    'content-type': 'application/json',
    'Idempotency-Key': `k6-${bot.id.slice(0, 8)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
}

/** Выполняет один реактивный GET-рефетч от имени бота и фиксирует метрики. */
function performReactiveGet(bot, path, op) {
  const res = http.get(`${API}${path}`, {
    headers: buildAuthHeaders(bot),
    tags: { op },
  });
  if (res.status === 200) {
    metrics.reactiveRefetchMs.add(res.timings.duration);
  } else {
    metrics.reactiveRefetchFail.add(1);
    if (Math.random() < 0.05) {
      console.log(`reactive ${op} ${res.status}: ${String(res.body).slice(0, 80)}`);
    }
  }
}

/**
 * Один сеанс бота. opts:
 *   sendEveryMs — период тика операций (джиттер ×0.75–1.25);
 *   mix — 'full' | 'msg' (только отправка);
 *   endTime — Date.now() окончания прогона;
 *   selfChurnProb — вероятность само-разрыва сокета на тике (churn-реализм);
 *   deliveryTimeoutMs — порог пропажи события (default 10s);
 *   reactiveRefetch — имитация клиентских батч-рефетчей при WS-событиях и реконнекте (#1432);
 *   isReconnect — признак переподключения после обрыва (запускает каскад счётчиков после join).
 * Возвращает 'done' | 'closed' | 'connect-failed'.
 */
export function botSession(bot, world, opts) {
  const url = `${GW}/socket.io/?EIO=4&transport=websocket`;
  const wsParams = HOST_HEADER ? { headers: { Host: HOST_HEADER } } : {};
  const st = {
    connected: false,
    pending: {}, // messageId → момент начала запроса отправки
    rxTail: '', // хвост недавних событий (матчинг «событие раньше ответа»)
    seq: 0,
    lastSeq: {},
    seenMsg: null,
    closedByServer: false,
    joined: { 1: false, 2: false }, // ack-id → conv:join подтверждён
    liveCounted: false,
    dirtyUnread: false,
    dirtyNotif: false,
    reconnectRefetchDone: !opts.isReconnect,
  };

  let res;
  try {
    res = ws.connect(url, wsParams, (socket) => {
      const startedAt = Date.now();

      socket.on('open', () => {
        socket.send(`40${JSON.stringify({ token: bot.token })}`);
      });

      socket.on('message', (msg) => {
        if (typeof msg !== 'string' || msg.length === 0) return;
        if (__ENV.RAW) console.log(`VU${__VU} rx ${msg.slice(0, 280)}`);
        if (msg === '2') {
          socket.send('3'); // engine.io keepalive
          return;
        }
        if (!msg.startsWith('4')) return;
        if (msg.startsWith('40') && !st.connected) {
          st.connected = true;
          metrics.connectMs.add(Date.now() - startedAt);
          metrics.live.add(1);
          st.liveCounted = true;
          // join с ack-запросом: операции начинаются только после подтверждения
          // членства (гонка «send до socket.join» даёт ложные пропуски).
          socket.send(`421["conv:join",{"conversationId":"${bot.teamId}"}]`);
          socket.send(`422["conv:join",{"conversationId":"${world.commonId}"}]`);
          return;
        }
        if (msg.startsWith('44')) {
          metrics.connectErrors.add(1);
          if (__ENV.DEBUG) console.log(`VU connect_error: ${msg.slice(0, 120)}`);
          socket.close();
          return;
        }
        const ackM = /^43(\d+)\[(.*)\]/.exec(msg);
        if (ackM) {
          st.joined[Number(ackM[1])] = ackM[2].includes('"ok":true');
          if (!ackM[2].includes('"ok":true')) metrics.opFail.add(1);
          return;
        }
        if (!msg.startsWith('42')) return;
        metrics.eventsRx.add(1);
        st.rxCount = (st.rxCount ?? 0) + 1;
        st.rxTail = `${st.rxTail ?? ''}\n${msg}`.slice(-16_000);
        if (msg.includes('"chat.typing"')) {
          metrics.typingRx.add(1);
          return;
        }
        // Доставка собственных сообщений: id → момент НАЧАЛА запроса отправки
        // (событие может прийти раньше HTTP-ответа — стрим-путь короче).
        for (const id of Object.keys(st.pending)) {
          if (msg.includes(id)) {
            metrics.delivery.add(Date.now() - st.pending[id]);
            delete st.pending[id];
          }
        }
        // Состояние для read-watermark, реакций и реактивных батч-рефетчей (#1432).
        const seqM = /"seq":(\d+)/.exec(msg);
        const convM = /"conversationId":"([0-9a-f-]{36})"/.exec(msg);
        if (seqM && convM) st.lastSeq[convM[1]] = Number(seqM[1]);
        if (convM && msg.includes('"chat.message_sent"')) {
          const idM = /"id":"([0-9a-f-]{36})"/.exec(msg);
          if (idM && !msg.includes(bot.id)) {
            st.seenMsg = { id: idM[1], conv: convM[1] };
            if (opts.reactiveRefetch) st.dirtyUnread = true;
          }
        }
        if (opts.reactiveRefetch && msg.includes('"notification.dispatch_requested"')) {
          st.dirtyNotif = true;
        }
      });

      socket.on('error', () => {
        if (!st.connected) metrics.failedAttempts.add(1);
      });
      socket.on('close', () => {
        if (st.liveCounted) {
          metrics.live.add(-1);
          st.liveCounted = false;
        }
        if (st.connected) {
          st.connected = false;
          st.closedByServer = true;
        }
        metrics.disconnects.add(1);
      });

      // Реактивный батчер (#1432): раз в ~2.5–4.5 с сбрасывает накопленные WS-сигналы
      // в реальные read-запросы (имитирует invalidation-batcher.ts с джиттером).
      if (opts.reactiveRefetch) {
        const batchInterval = Math.round(2500 + Math.random() * 2000);
        socket.setInterval(() => {
          if (!st.connected || Date.now() >= opts.endTime) return;
          if (!st.reconnectRefetchDone && st.joined[1] && st.joined[2]) {
            st.reconnectRefetchDone = true;
            performReactiveGet(
              bot,
              '/api/v1/chat/conversations/unread-summary',
              'reconnect_unread',
            );
            performReactiveGet(bot, '/api/v1/tasks/counters', 'reconnect_tasks_counters');
            performReactiveGet(bot, '/api/v1/letters/counters', 'reconnect_letters_counters');
            performReactiveGet(bot, '/api/v1/notifications/summary', 'reconnect_notif');
            return;
          }
          if (st.dirtyUnread) {
            st.dirtyUnread = false;
            // ~25% клиентов открывают/обновляют сводку непрочитанных по приходу пачки сообщений.
            if (Math.random() < 0.25) {
              performReactiveGet(
                bot,
                '/api/v1/chat/conversations/unread-summary',
                'reactive_unread',
              );
            }
          }
          if (st.dirtyNotif) {
            st.dirtyNotif = false;
            performReactiveGet(bot, '/api/v1/notifications/summary', 'reactive_notif');
          }
        }, batchInterval);
      }

      // Тик операций: джиттер периода рассинхронизирует VU (без синхроволн).
      const every = Math.round(opts.sendEveryMs * (0.75 + Math.random() * 0.5));
      socket.setInterval(() => {
        if (!st.connected || !st.joined[1] || !st.joined[2]) return;
        if (Date.now() >= opts.endTime) return;
        if (opts.selfChurnProb && Math.random() < opts.selfChurnProb) {
          socket.close(); // смоделированный уход пользователя/обрыв сети
          return;
        }
        const roll = Math.random();
        const target = Math.random() < 0.5 ? bot.teamId : world.commonId;
        if (opts.mix === 'msg' || roll < 0.55) {
          st.seq += 1;
          const startedAt = Date.now();
          const r = http.post(
            `${API}/api/v1/chat/conversations/${target}/messages`,
            JSON.stringify({ text: buildMessageText(st.seq, opts.realisticText) }),
            { headers: buildJsonHeaders(bot), tags: { op: 'send' } },
          );
          if (r.status !== 201) {
            metrics.sendFail.add(1);
            if (Math.random() < 0.05)
              console.log(`send ${r.status}: ${String(r.body).slice(0, 80)}`);
          } else {
            const id = r.json('id');
            if ((st.rxTail ?? '').includes(id)) {
              // событие уже на сокете (пришло раньше ответа) — доставка мгновенная
              metrics.delivery.add(Date.now() - startedAt);
            } else {
              st.pending[id] = startedAt;
            }
          }
        } else if (roll < 0.7) {
          socket.send(`42["chat.typing",{"conversationId":"${target}"}]`);
        } else if (roll < 0.85) {
          const ids = Object.keys(st.lastSeq);
          if (ids.length > 0) {
            const conv = ids[ids.length - 1];
            const r = http.post(
              `${API}/api/v1/chat/conversations/${conv}/read`,
              JSON.stringify({ upToSeq: st.lastSeq[conv] }),
              { headers: buildJsonHeaders(bot), tags: { op: 'read' } },
            );
            if (r.status >= 400) metrics.opFail.add(1);
          }
        } else if (roll < 0.95 && st.seenMsg) {
          const r = http.post(
            `${API}/api/v1/chat/conversations/${st.seenMsg.conv}/messages/${st.seenMsg.id}/reactions`,
            JSON.stringify({ emoji: EMOJIS[st.seq % EMOJIS.length] }),
            { headers: buildJsonHeaders(bot), tags: { op: 'react' } },
          );
          if (r.status >= 400) metrics.opFail.add(1);
        }
        // roll >= 0.95 — «думает», без операции
      }, every);

      // Таймаут доставки: событие не вернулось на живой сокет за порог.
      socket.setInterval(() => {
        const limit = opts.deliveryTimeoutMs ?? 10_000;
        for (const id of Object.keys(st.pending)) {
          if (Date.now() - st.pending[id] > limit) {
            metrics.missed.add(1);
            if (__ENV.DEBUG) {
              console.log(
                `missed: VU=${__VU} msg=${id} age=${Date.now() - st.pending[id]}ms rx=${st.rxCount ?? 0}`,
              );
            }
            delete st.pending[id];
          }
        }
      }, 2000);

      socket.setTimeout(() => socket.close(), Math.max(1000, opts.endTime - Date.now()));
    });
  } catch {
    metrics.failedAttempts.add(1);
    return 'connect-failed';
  }

  if (res.status !== 101) {
    metrics.failedAttempts.add(1);
    return 'connect-failed';
  }
  return st.closedByServer ? 'closed' : 'done';
}
