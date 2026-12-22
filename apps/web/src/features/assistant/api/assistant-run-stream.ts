import { useAuthStore } from '../../../shared/auth-store.js';
import { currentSessionEpoch } from '../../../shared/lib/session-epoch.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { SseFrameParser } from '../model/assistant-stream.js';
import { applyRunStreamEvent } from './assistant-run-events.js';

/**
 * Поток прогона ассистента (#893, #896): SSE через `fetch`, восстановление по
 * `Last-Event-ID`, сборка живого буфера из событий журнала. Вынесено из
 * `assistant-api.ts` по I5: подписка на поток и хуки запросов — разные
 * ответственности; файл `assistant-api.ts` реэкспортирует эти функции, чтобы
 * существующие импорты не менялись.
 *
 * При завершении прогона вызывается `onDone` (инвалидация истории), а буфер
 * стора остаётся до прихода серверных сообщений: лента не мигает.
 */

let activeStream: AbortController | null = null;
/** Хук завершения потока: подписка на отложенное продолжение пачки (#916). */
let streamEndHook: ((sessionId: string, info: { aborted: boolean }) => void) | null = null;

/**
 * Подписка на «поток сессии завершился сам». Регистрирует слой выше
 * (`assistant-api.ts`): при отложенном продолжении пачки подписка на
 * зарезервированный прогон откладывается и включается здесь.
 */
export function setRunStreamEndHook(
  hook: ((sessionId: string, info: { aborted: boolean }) => void) | null,
): void {
  streamEndHook = hook;
}

/** Остановить текущий поток (смена сессии / закрытие окна / новый вопрос). */
export function stopRunStream(): void {
  activeStream?.abort();
  activeStream = null;
}

/**
 * Слушается ли поток прямо сейчас. Живой буфер стора переживает закрытие
 * окна, а поток — нет: по этому признаку окно отличает «прогон уже течёт»
 * от «буфер замёрз, нужен повторный подхват» (#896).
 */
export function isRunStreamActive(): boolean {
  return activeStream !== null && !activeStream.signal.aborted;
}

/**
 * Подписка на поток прогона. Реконнект при обрыве — с `Last-Event-ID`:
 * сервер отдаст пропущенные события, дублей не будет.
 */
export function startRunStream(
  runId: string,
  sessionId: string,
  onDone: (info: { aborted: boolean }) => void,
): void {
  stopRunStream();
  const controller = new AbortController();
  activeStream = controller;
  // Эпоха сессии на момент старта: при выходе/смене пользователя поток не трогает новый стор.
  const epoch = currentSessionEpoch();
  const isStale = () => controller.signal.aborted || currentSessionEpoch() !== epoch;
  const store = useAssistantStore.getState();
  let lastEventId = 0;
  let finished = false;
  let networkFailures = 0;
  let emptyReconnects = 0;
  let refreshedOn401 = false;
  const MAX_NETWORK_FAILURES = 5;
  const MAX_EMPTY_RECONNECTS = 5;

  /** Задержка с мгновенной отменой при закрытии потока. */
  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

  const run = async (): Promise<void> => {
    while (!isStale() && !finished) {
      try {
        const token = useAuthStore.getState().accessToken;
        const response = await fetch(`/api/v1/assistant/runs/${runId}/stream`, {
          headers: {
            accept: 'text/event-stream',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(lastEventId > 0 ? { 'last-event-id': String(lastEventId) } : {}),
          },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (isStale()) break;
        // OPS-06: если access-токен истёк во время долгого прогона — один прозрачный refresh.
        if (response.status === 401 && !refreshedOn401) {
          refreshedOn401 = true;
          const ok = await useAuthStore.getState().tryRefresh();
          if (isStale()) break;
          if (ok) continue;
        }
        if (!response.ok || !response.body) {
          finished = true;
          store.finishLive(
            'error',
            {
              code: `HTTP_${response.status}`,
              message: 'Не удалось открыть поток ответа',
            },
            runId,
          );
          break;
        }
        networkFailures = 0;
        refreshedOn401 = false;
        const prevLastEventId = lastEventId;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseFrameParser();
        // Отслеживаем завершение потока: при досрочном выходе отменяем чтение до releaseLock.
        let streamDone = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              streamDone = true;
              break;
            }
            if (isStale()) break;
            for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
              if (isStale()) break;
              lastEventId = applyRunStreamEvent(
                runId,
                sessionId,
                frame.id,
                frame.event,
                frame.data,
                lastEventId,
                () => {
                  finished = true;
                },
              );
              if (finished) break;
            }
            if (finished || isStale()) break;
          }
        } finally {
          if (!streamDone) {
            void reader.cancel().catch(() => undefined);
          }
          reader.releaseLock();
        }
        if (finished || isStale()) break;
        if (lastEventId > prevLastEventId) {
          emptyReconnects = 0;
        } else {
          emptyReconnects += 1;
          // Защита от бесконечного цикла пустых переподключений без прогресса.
          if (emptyReconnects >= MAX_EMPTY_RECONNECTS) {
            finished = true;
            if (!isStale()) {
              store.finishLive(
                'error',
                { code: 'internal', message: 'Поток ответа прерван' },
                runId,
              );
            }
            break;
          }
        }
        // Поток закрылся без терминального события — восстановление.
        await sleep(400, controller.signal);
        if (isStale()) break;
      } catch {
        if (isStale()) break;
        networkFailures += 1;
        // OPS-06: ограниченный exponential backoff при обрыве сети или оффлайне.
        if (networkFailures >= MAX_NETWORK_FAILURES) {
          finished = true;
          if (!isStale()) {
            store.finishLive(
              'error',
              {
                code: 'network_error',
                message: 'Соединение с потоком ответа прервано',
              },
              runId,
            );
          }
          break;
        }
        // Добавляем ±20% джиттер к задержке реконнекта, чтобы избежать одновременных всплесков.
        const baseDelay = Math.min(800 * 2 ** (networkFailures - 1), 10_000);
        const delay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
        await sleep(delay, controller.signal);
        if (isStale()) break;
      }
    }
    if (controller.signal === activeStream?.signal) activeStream = null;
    // `aborted` — поток прерван сменой диалога/сбросом, а не завершился сам:
    // подписываться на отложенное продолжение в этом случае нельзя.
    const info = { aborted: isStale() };
    onDone(info);
    streamEndHook?.(sessionId, info);
  };

  void run().catch(() => {
    if (isStale()) return;
    store.finishLive('error', { code: 'internal', message: 'Поток ответа прерван' }, runId);
  });
}
