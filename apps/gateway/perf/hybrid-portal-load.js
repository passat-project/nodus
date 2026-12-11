/* global __ENV, __VU, open */
import http from 'k6/http';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

import { API, botSession, buildAuthHeaders, buildJsonHeaders, metrics } from './lib/bot-engine.js';
import {
  buildHybridOptions,
  buildTinyPngMultipart,
  COUNTER_PATHS,
  ILIKE_QUERIES,
  INSTANT_QUERIES,
  pickRandom,
  SEMANTIC_QUERIES,
  WIDGET_BODIES,
} from './lib/hybrid-data.js';

/**
 * Гибридный реалистичный нагрузочный профиль Nodus (#1432):
 * гоняет трафик через ПОЛНЫЙ продовый путь `Caddy → Nginx → API/Gateway`
 * (`BASE_URL=https://nodus.by` или `BASE_URL=https://127.0.0.1` +
 * `HOST_HEADER=nodus.by`) и имитирует одновременную работу офиса:
 * реактивные WS-боты, счётчики левой рейки, списки с ILIKE и BI-виджеты Главной,
 * медиа/304 + multipart PNG через sharp, мутации задач, быстрый и умный поиск с пагинацией.
 */

const DURATION_MS = Number(__ENV.DURATION_MS ?? 5 * 60_000);
const DURATION_S = Math.max(30, Math.round(DURATION_MS / 1000));
const SEND_EVERY_MS = Number(__ENV.SEND_EVERY_MS ?? 20_000);

const countersMs = new Trend('portal_counters_ms', true);
const countersFail = new Counter('portal_counters_failures');
const listsMs = new Trend('portal_lists_ms', true);
const listsFail = new Counter('portal_lists_failures');
const widgetsMs = new Trend('portal_widgets_ms', true);
const widgetsFail = new Counter('portal_widgets_failures');
const mediaMs = new Trend('portal_media_ms', true);
const media304Count = new Counter('portal_media_304_hits');
const mediaFail = new Counter('portal_media_failures');
const uploadMs = new Trend('portal_upload_ms', true);
const uploadFail = new Counter('portal_upload_failures');
const mutationMs = new Trend('portal_mutation_ms', true);
const mutationFail = new Counter('portal_mutation_failures');
const searchInstantMs = new Trend('search_instant_ms', true);
const searchInstantFail = new Counter('search_instant_failures');
const searchSemanticMs = new Trend('search_semantic_ms', true);
const searchSemanticPage2Ms = new Trend('search_semantic_page2_ms', true);
const searchSemanticFail = new Counter('search_semantic_failures');
const searchSemanticDegraded = new Counter('search_semantic_degraded');

const world = new SharedArray('world', () => [JSON.parse(open('./run/world.json'))]);
const TINY_PNG_MULTIPART = buildTinyPngMultipart();
/** Кэш подписанного URL аватарки на VU (обновляется раз в 60 с через справочник). */
let cachedAvatarUrl = null;
let cachedAvatarAt = 0;

export const options = buildHybridOptions({
  durationMs: DURATION_MS,
  durationS: DURATION_S,
  vus: Number(__ENV.VUS ?? 200),
  countersRpm: Number(__ENV.COUNTERS_RPM ?? 240),
  listsRpm: Number(__ENV.LISTS_RPM ?? 240),
  searchInstantRpm: Number(__ENV.SEARCH_INSTANT_RPM ?? 45),
  mediaRpm: Number(__ENV.MEDIA_RPM ?? 60),
  mutationsRpm: Number(__ENV.MUTATIONS_RPM ?? 30),
  searchSemanticRpm: Number(__ENV.SEARCH_SEMANTIC_RPM ?? 12),
  uploadsMix: __ENV.UPLOADS_MIX !== '0',
  mutationsMix: __ENV.MUTATIONS_MIX !== '0',
  semanticMix: __ENV.SEMANTIC_MIX !== '0',
});

/** 1. Реактивный WS-бот с реконнектами и батчевыми рефетчами. */
export function wsReactive() {
  const w = world[0];
  const bot = w.bots[(__VU - 1) % w.bots.length];
  const endAt = Date.now() + DURATION_MS;
  let attempt = 0;
  while (Date.now() < endAt) {
    botSession(bot, w, {
      sendEveryMs: SEND_EVERY_MS,
      mix: __ENV.MIX ?? 'full',
      realisticText: true,
      reactiveRefetch: true,
      isReconnect: attempt > 0,
      endTime: endAt,
      selfChurnProb: Number(__ENV.SELF_CHURN_PROB ?? 0.004),
      deliveryTimeoutMs: 15_000,
    });
    attempt += 1;
    if (Date.now() < endAt) {
      metrics.reconnects.add(1);
      sleep(1 + Math.random() * 3);
    }
  }
}

/** 2. Счётчики левой рейки навигации. */
export function countersTick() {
  const bot = pickRandom(world[0].bots);
  const [path, op] = pickRandom(COUNTER_PATHS);
  const res = http.get(`${API}${path}`, { headers: buildAuthHeaders(bot), tags: { op } });
  if (res.status === 200) {
    countersMs.add(res.timings.duration);
  } else {
    countersFail.add(1);
    if (Math.random() < 0.1)
      console.log(`counters ${op} ${res.status}: ${String(res.body).slice(0, 80)}`);
  }
}

/** 3. Списки, фильтры ILIKE, карточки сущностей и BI-виджеты Главной. */
export function listsAndHomeTick() {
  const w = world[0];
  const bot = pickRandom(w.bots);
  const roll = Math.random();

  if (roll < 0.2) {
    const body = pickRandom(WIDGET_BODIES);
    const res = http.post(`${API}/api/v1/home/widgets/query`, JSON.stringify(body), {
      headers: buildJsonHeaders(bot),
      tags: { op: `widget_${body.metric}` },
    });
    if (res.status === 200) {
      widgetsMs.add(res.timings.duration);
    } else {
      widgetsFail.add(1);
      if (Math.random() < 0.1)
        console.log(`widget ${body.metric} ${res.status}: ${String(res.body).slice(0, 80)}`);
    }
    return;
  }

  const q = encodeURIComponent(pickRandom(ILIKE_QUERIES));
  let path = '/api/v1/home/summary';
  let op = 'home_summary';
  if (roll < 0.35) [path, op] = ['/api/v1/chat/conversations?limit=50', 'chat_conversations'];
  else if (roll < 0.48) [path, op] = ['/api/v1/tasks?limit=30', 'tasks_list'];
  else if (roll < 0.58) [path, op] = [`/api/v1/tasks?limit=30&search=${q}`, 'tasks_ilike'];
  else if (roll < 0.7) [path, op] = ['/api/v1/letters?box=incoming&limit=30', 'letters_list'];
  else if (roll < 0.78)
    [path, op] = [`/api/v1/letters?box=incoming&limit=30&search=${q}`, 'letters_ilike'];
  else if (roll < 0.88) [path, op] = ['/api/v1/projects?limit=30', 'projects_list'];
  else if (roll < 0.94 && w.sampleTaskIds?.length > 0)
    [path, op] = [`/api/v1/tasks/${pickRandom(w.sampleTaskIds)}`, 'task_card'];
  else if (w.sampleProjectIds?.length > 0)
    [path, op] = [`/api/v1/projects/${pickRandom(w.sampleProjectIds)}`, 'project_card'];

  const res = http.get(`${API}${path}`, { headers: buildAuthHeaders(bot), tags: { op } });
  if (res.status === 200) {
    listsMs.add(res.timings.duration);
  } else {
    listsFail.add(1);
    if (Math.random() < 0.1)
      console.log(`lists ${op} ${res.status}: ${String(res.body).slice(0, 80)}`);
  }
}

/** 4. Медиа-файлы (If-None-Match → 304) и multipart-загрузка PNG через sharp. */
export function mediaAndUploadTick() {
  const w = world[0];
  const bot = pickRandom(w.bots);

  if (Math.random() < 0.7 && w.adminId) {
    if (cachedAvatarAt === 0 || Date.now() - cachedAvatarAt > 60_000) {
      const uRes = http.get(`${API}/api/v1/directory/users/${w.adminId}`, {
        headers: buildAuthHeaders(bot),
        tags: { op: 'media_user_profile' },
      });
      if (uRes.status === 200) {
        cachedAvatarUrl = uRes.json('avatarUrl') || null;
        cachedAvatarAt = Date.now();
      }
    }
    if (cachedAvatarUrl) {
      const r1 = http.get(`${API}${cachedAvatarUrl}`, {
        headers: buildAuthHeaders(bot),
        tags: { op: 'media_get' },
      });
      if (r1.status === 200) {
        mediaMs.add(r1.timings.duration);
        const etag = r1.headers.Etag || r1.headers.ETag;
        if (etag) {
          const r2 = http.get(`${API}${cachedAvatarUrl}`, {
            headers: buildAuthHeaders(bot, { 'If-None-Match': etag }),
            tags: { op: 'media_304' },
          });
          if (r2.status === 304) media304Count.add(1);
          else if (r2.status !== 200) mediaFail.add(1);
        }
      } else {
        mediaFail.add(1);
      }
      return;
    }
  }

  const headers = buildAuthHeaders(bot, {
    'content-type': TINY_PNG_MULTIPART.contentType,
    'Idempotency-Key': `k6-up-${bot.id.slice(0, 8)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
  const res = http.post(`${API}/api/v1/chat/attachments`, TINY_PNG_MULTIPART.body, {
    headers,
    tags: { op: 'attachment_upload' },
  });
  if (res.status === 201) {
    uploadMs.add(res.timings.duration);
    const attId = res.json('id');
    if (attId) {
      http.del(`${API}/api/v1/chat/attachments/${attId}`, null, {
        headers: buildAuthHeaders(bot, {
          'Idempotency-Key': `k6-del-${attId}-${Date.now()}`,
        }),
        tags: { op: 'attachment_cleanup' },
      });
    }
  } else {
    uploadFail.add(1);
    if (Math.random() < 0.2) console.log(`upload ${res.status}: ${String(res.body).slice(0, 100)}`);
  }
}

/** 5. Мутации задач: создание тестовой задачи [k6] и обновление описания. */
export function mutationsTick() {
  const w = world[0];
  const bot = pickRandom(w.bots);
  const peer = pickRandom(w.bots);
  const createRes = http.post(
    `${API}/api/v1/tasks`,
    JSON.stringify({
      title: `[k6] Нагрузочная задача ${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      assigneeId: peer.id,
    }),
    { headers: buildJsonHeaders(bot), tags: { op: 'task_create' } },
  );
  if (createRes.status !== 201) {
    mutationFail.add(1);
    if (Math.random() < 0.2)
      console.log(`task_create ${createRes.status}: ${String(createRes.body).slice(0, 100)}`);
    return;
  }
  mutationMs.add(createRes.timings.duration);
  const taskId = createRes.json('id');
  if (taskId) {
    const patchRes = http.patch(
      `${API}/api/v1/tasks/${taskId}`,
      JSON.stringify({ description: 'Обновлено нагрузочным тестом k6 (#1432).' }),
      { headers: buildJsonHeaders(bot), tags: { op: 'task_patch' } },
    );
    if (patchRes.status === 200) mutationMs.add(patchRes.timings.duration);
    else mutationFail.add(1);
  }
}

/** 6a. Быстрый поиск (`mode=instant`). */
export function searchInstantTick() {
  const bot = pickRandom(world[0].bots);
  const q = pickRandom(INSTANT_QUERIES);
  const res = http.get(`${API}/api/v1/search?q=${encodeURIComponent(q)}&mode=instant&limit=10`, {
    headers: buildAuthHeaders(bot),
    tags: { op: 'search_instant' },
  });
  if (res.status === 200) searchInstantMs.add(res.timings.duration);
  else searchInstantFail.add(1);
}

/** 6b. Умный поиск (`mode=semantic`) + пагинация 2-й страницы по курсору (`SearchSemanticCache`). */
export function searchSemanticPagedTick() {
  const bot = pickRandom(world[0].bots);
  const q = pickRandom(SEMANTIC_QUERIES);
  const r1 = http.get(`${API}/api/v1/search?q=${encodeURIComponent(q)}&mode=semantic&limit=8`, {
    headers: buildAuthHeaders(bot),
    tags: { op: 'search_semantic_p1' },
  });
  if (r1.status !== 200) {
    searchSemanticFail.add(1);
    return;
  }
  searchSemanticMs.add(r1.timings.duration);
  if (String(r1.body).includes('"degradedToInstant":true')) searchSemanticDegraded.add(1);
  const nextCursor = r1.json('nextCursor');
  if (nextCursor) {
    const r2 = http.get(
      `${API}/api/v1/search?q=${encodeURIComponent(q)}&mode=semantic&limit=8&cursor=${encodeURIComponent(nextCursor)}`,
      { headers: buildAuthHeaders(bot), tags: { op: 'search_semantic_p2' } },
    );
    if (r2.status === 200) searchSemanticPage2Ms.add(r2.timings.duration);
    else searchSemanticFail.add(1);
  }
}
