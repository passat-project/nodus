/* global __ENV, __VU, open */
import http from 'k6/http';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

import { API, botSession, metrics } from './lib/bot-engine.js';

/**
 * Часовой профиль НФТ (#117 / #473, обязательный перед пилотом):
 * 1) `soak`: 300 WS-соединений, ~500 реалистичных сообщений/мин (реально активируют
 *    эпизоды чата, `nodus_embed` GPU и вставки HNSW `search_chunks`), саморазрывы
 *    сокетов и рестарт `nodus_gateway` на 30-й минуте (из `tools/run-soak.sh`).
 * 2) `portal_api` (при `PORTAL_MIX !== '0'`): «Мои действия» (`/home/summary`),
 *    реестры задач/писем/проектов/БЗ и карточки задач (`p95 < 200 мс`).
 * 3) `search_instant` (при `PORTAL_MIX !== '0'`): живой быстрый поиск (`mode=instant`)
 *    под штормом сообщений (`p95 < 250 мс`).
 * 4) `search_semantic` (при `SEMANTIC_MIX !== '0'`): живой умный поиск (`mode=semantic`)
 *    поверх фоновой векторизации — проверка шлюза приоритетов `AiSearchPriorityGate`.
 */

const DURATION_MS = Number(__ENV.DURATION_MS ?? 61 * 60_000);
const DURATION_S = Math.max(30, Math.round(DURATION_MS / 1000));
const SEND_EVERY_MS = Number(__ENV.SEND_EVERY_MS ?? 20_000); // 300 VU × 55% тиков ≈ 500 сообщ/мин
const REALISTIC_TEXT = __ENV.REALISTIC_TEXT !== '0';
const PORTAL_MIX = __ENV.PORTAL_MIX !== '0';
const SEMANTIC_MIX = __ENV.SEMANTIC_MIX !== '0';

const portalApiMs = new Trend('portal_api_ms', true);
const portalApiFail = new Counter('portal_api_failures');
const searchInstantMs = new Trend('search_instant_ms', true);
const searchInstantFail = new Counter('search_instant_failures');
const searchSemanticMs = new Trend('search_semantic_ms', true);
const searchSemanticFail = new Counter('search_semantic_failures');
const searchSemanticDegraded = new Counter('search_semantic_degraded');

/** Реальные слова для быстрого поиска `mode=instant` под нагрузкой. */
const INSTANT_QUERIES = [
  'АСУЭ',
  'теплоизоляция',
  'Navisworks',
  'фундамент',
  'генератор',
  'экспертиза',
  'венткамера',
  'смета',
];

/** Реальные смысловые запросы для умного поиска `mode=semantic` под нагрузкой. */
const SEMANTIC_QUERIES = [
  'интеграция системы учета электроэнергии и диспетчеризации',
  'чем утеплить горячую трубу в котельной',
  'резервное электропитание при аварии на объекте',
  'проверка пересечений инженерных сетей и коллизий',
  'агрессивные подземные воды разрушают фундамент',
  'лишний металл в смете временных конструкций',
];

const world = new SharedArray('world', () => [JSON.parse(open('./run/world.json'))]);

const scenarios = {
  soak: {
    executor: 'per-vu-iterations',
    exec: 'wsSoak',
    vus: Number(__ENV.VUS ?? 300),
    iterations: 1,
    maxDuration: `${Math.ceil((DURATION_MS + 300_000) / 1000)}s`,
    gracefulStop: '30s',
  },
};

if (PORTAL_MIX) {
  scenarios.portal_api = {
    executor: 'constant-arrival-rate',
    exec: 'portalApiTick',
    rate: Number(__ENV.PORTAL_API_RPM ?? 180), // 180 req/min = 3 req/s
    timeUnit: '1m',
    duration: `${DURATION_S}s`,
    preAllocatedVUs: 10,
    maxVUs: 40,
  };
  scenarios.search_instant = {
    executor: 'constant-arrival-rate',
    exec: 'searchInstantTick',
    rate: Number(__ENV.SEARCH_INSTANT_RPM ?? 30), // 30 req/min
    timeUnit: '1m',
    duration: `${DURATION_S}s`,
    preAllocatedVUs: 4,
    maxVUs: 15,
  };
}

if (SEMANTIC_MIX) {
  scenarios.search_semantic = {
    executor: 'constant-arrival-rate',
    exec: 'searchSemanticTick',
    rate: Number(__ENV.SEARCH_SEMANTIC_RPM ?? 10), // 10 req/min (каждые 6 с)
    timeUnit: '1m',
    duration: `${DURATION_S}s`,
    preAllocatedVUs: 3,
    maxVUs: 8,
  };
}

export const options = {
  scenarios,
  thresholds: {
    chat_delivery_ms: ['p(95)<200'],
    chat_send_failures: ['count==0'],
    ws_connect_errors: ['count==0'],
    chat_missed_events: ['count<300'],
    ...(PORTAL_MIX
      ? {
          portal_api_ms: ['p(95)<200'],
          portal_api_failures: ['count==0'],
          search_instant_ms: ['p(95)<250'],
          search_instant_failures: ['count==0'],
        }
      : {}),
    ...(SEMANTIC_MIX
      ? {
          search_semantic_failures: ['count==0'],
          search_semantic_degraded: ['count==0'],
        }
      : {}),
  },
};

/** Возвращает заголовки авторизации случайного бота. */
function authHeaders(bot) {
  return { authorization: `Bearer ${bot.token}` };
}

/** Основная WS-нагрузка чатов + саморазрывы. */
export function wsSoak() {
  const w = world[0];
  const bot = w.bots[(__VU - 1) % w.bots.length];
  const endAt = Date.now() + DURATION_MS;
  while (Date.now() < endAt) {
    botSession(bot, w, {
      sendEveryMs: SEND_EVERY_MS,
      mix: __ENV.MIX ?? 'full',
      realisticText: REALISTIC_TEXT,
      endTime: endAt,
      selfChurnProb: Number(__ENV.SELF_CHURN_PROB ?? 0.003),
      deliveryTimeoutMs: 15_000,
    });
    if (Date.now() < endAt) {
      metrics.reconnects.add(1);
      sleep(0.5 + Math.random() * 2);
    }
  }
}

/** Смешанная офисная нагрузка HTTP API (#473): Мои действия, задачи, письма, проекты, БЗ. */
export function portalApiTick() {
  const w = world[0];
  const bot = w.bots[Math.floor(Math.random() * w.bots.length)];
  const roll = Math.random();
  let url;
  let op;
  if (roll < 0.25) {
    url = `${API}/api/v1/home/summary`;
    op = 'home_summary';
  } else if (roll < 0.5) {
    url = `${API}/api/v1/tasks?limit=30`;
    op = 'tasks_list';
  } else if (roll < 0.65 && w.sampleTaskIds && w.sampleTaskIds.length > 0) {
    const tid = w.sampleTaskIds[Math.floor(Math.random() * w.sampleTaskIds.length)];
    url = `${API}/api/v1/tasks/${tid}`;
    op = 'task_card';
  } else if (roll < 0.8) {
    url = `${API}/api/v1/letters?box=incoming&limit=30`;
    op = 'letters_list';
  } else if (roll < 0.92) {
    url = `${API}/api/v1/projects?limit=30`;
    op = 'projects_list';
  } else {
    url = `${API}/api/v1/kb/spaces`;
    op = 'kb_spaces';
  }
  const res = http.get(url, { headers: authHeaders(bot), tags: { op } });
  if (res.status === 200) {
    portalApiMs.add(res.timings.duration);
  } else {
    portalApiFail.add(1);
    if (Math.random() < 0.1)
      console.log(`portal_api ${op} ${res.status}: ${String(res.body).slice(0, 100)}`);
  }
}

/** Живой быстрый поиск (`mode=instant`) параллельно со спамом сообщений. */
export function searchInstantTick() {
  const w = world[0];
  const bot = w.bots[Math.floor(Math.random() * w.bots.length)];
  const q = INSTANT_QUERIES[Math.floor(Math.random() * INSTANT_QUERIES.length)];
  const res = http.get(`${API}/api/v1/search?q=${encodeURIComponent(q)}&mode=instant&limit=10`, {
    headers: authHeaders(bot),
    tags: { op: 'search_instant' },
  });
  if (res.status === 200) {
    searchInstantMs.add(res.timings.duration);
  } else {
    searchInstantFail.add(1);
    if (Math.random() < 0.2)
      console.log(`search_instant ${res.status}: ${String(res.body).slice(0, 100)}`);
  }
}

/** Живой умный поиск (`mode=semantic`) поверх фоновой векторизации чатов (проверка GPU PriorityGate). */
export function searchSemanticTick() {
  const w = world[0];
  const bot = w.bots[Math.floor(Math.random() * w.bots.length)];
  const q = SEMANTIC_QUERIES[Math.floor(Math.random() * SEMANTIC_QUERIES.length)];
  const res = http.get(`${API}/api/v1/search?q=${encodeURIComponent(q)}&mode=semantic&limit=8`, {
    headers: authHeaders(bot),
    tags: { op: 'search_semantic' },
  });
  if (res.status === 200) {
    searchSemanticMs.add(res.timings.duration);
    if (String(res.body).includes('"degradedToInstant":true')) {
      searchSemanticDegraded.add(1);
    }
  } else {
    searchSemanticFail.add(1);
    if (Math.random() < 0.3)
      console.log(`search_semantic ${res.status}: ${String(res.body).slice(0, 100)}`);
  }
}
