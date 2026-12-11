import encoding from 'k6/encoding';

/**
 * Справочные данные и фикстуры для гибридного нагрузочного профиля Nodus (#1432):
 * вынесены из `hybrid-portal-load.js` ради соблюдения лимита I5 (≤ 300 строк).
 */

/** Минимальный валидный 1×1 PNG (68 байт) для проверки multipart + sharp-лимитера. */
export const TINY_PNG_BYTES = encoding.b64decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'std',
  'b',
);

const MULTIPART_BOUNDARY = '----NodusK6Boundary1432';

/**
 * Собирает детерминированное тело `multipart/form-data` в `ArrayBuffer` с
 * ГАРАНТИРОВАННЫМ порядком частей (`size`, `width`, `height`, затем `file`).
 * В Grafana k6 передача plain JS-объекта в `http.post` переводит поля в Go `map`
 * со случайным порядком обхода, из-за чего `file` приходит раньше `size` и серверный
 * стримовый `AttachmentsController.readMultipart` отклоняет запрос с 400 (#1432).
 */
export function buildTinyPngMultipart() {
  const pngBytes = new Uint8Array(TINY_PNG_BYTES);
  const headText =
    `--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="size"\r\n\r\n${pngBytes.byteLength}\r\n` +
    `--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="width"\r\n\r\n1\r\n` +
    `--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="height"\r\n\r\n1\r\n` +
    `--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="k6-probe.png"\r\n` +
    `Content-Type: image/png\r\n\r\n`;
  const tailText = `\r\n--${MULTIPART_BOUNDARY}--\r\n`;

  const encodeAscii = (str) => {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i += 1) out[i] = str.charCodeAt(i);
    return out;
  };
  const head = encodeAscii(headText);
  const tail = encodeAscii(tailText);
  const body = new Uint8Array(head.byteLength + pngBytes.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(pngBytes, head.byteLength);
  body.set(tail, head.byteLength + pngBytes.byteLength);

  return {
    contentType: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
    body: body.buffer,
  };
}

/** Подстроки для ILIKE-фильтров списков задач и писем. */
export const ILIKE_QUERIES = [
  'проект',
  'соглас',
  'письм',
  'задач',
  'раздел',
  'смета',
  'КЖ',
  'ОВиК',
];

/** Реальные запросы для быстрого поиска `mode=instant`. */
export const INSTANT_QUERIES = [
  'АСУЭ',
  'теплоизоляция',
  'Navisworks',
  'фундамент',
  'генератор',
  'экспертиза',
  'венткамера',
  'смета',
];

/** Реальные смысловые запросы для умного поиска `mode=semantic`. */
export const SEMANTIC_QUERIES = [
  'интеграция системы учета электроэнергии и диспетчеризации',
  'чем утеплить горячую трубу в котельной',
  'резервное электропитание при аварии на объекте',
  'проверка пересечений инженерных сетей и коллизий',
  'агрессивные подземные воды разрушают фундамент',
  'лишний металл в смете временных конструкций',
];

/** Тела запросов BI-виджетов Главной (`POST /api/v1/home/widgets/query`). */
export const WIDGET_BODIES = [
  { kind: 'kpi', source: 'tasks', metric: 'tasks_active', period: '30d' },
  { kind: 'chart', source: 'tasks', metric: 'tasks_completed_trend', period: '30d' },
  { kind: 'kpi', source: 'correspondence', metric: 'letters_incoming', period: '30d' },
  { kind: 'kpi', source: 'projects', metric: 'projects_active', period: '30d' },
];

/** Счётчики левой рейки навигации для `countersTick`. */
export const COUNTER_PATHS = [
  ['/api/v1/tasks/counters', 'tasks_counters'],
  ['/api/v1/letters/counters', 'letters_counters'],
  ['/api/v1/projects/counters', 'projects_counters'],
  ['/api/v1/chat/conversations/unread-summary', 'chat_unread_summary'],
  ['/api/v1/notifications/summary', 'notifications_summary'],
];

/** Возвращает случайный элемент непустого массива. */
export function pickRandom(items) {
  return items[Math.floor(Math.random() * items.length)];
}

/** Собирает словарь сценариев и порогов k6 для гибридного прогона. */
export function buildHybridOptions(cfg) {
  const scenarios = {
    ws_reactive: {
      executor: 'per-vu-iterations',
      exec: 'wsReactive',
      vus: cfg.vus,
      iterations: 1,
      maxDuration: `${Math.ceil((cfg.durationMs + 180_000) / 1000)}s`,
      gracefulStop: '20s',
    },
    left_rail_counters: {
      executor: 'constant-arrival-rate',
      exec: 'countersTick',
      rate: cfg.countersRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 8,
      maxVUs: 30,
    },
    portal_lists_and_home: {
      executor: 'constant-arrival-rate',
      exec: 'listsAndHomeTick',
      rate: cfg.listsRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 10,
      maxVUs: 40,
    },
    search_instant: {
      executor: 'constant-arrival-rate',
      exec: 'searchInstantTick',
      rate: cfg.searchInstantRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 4,
      maxVUs: 15,
    },
  };

  if (cfg.uploadsMix) {
    scenarios.media_and_uploads = {
      executor: 'constant-arrival-rate',
      exec: 'mediaAndUploadTick',
      rate: cfg.mediaRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 4,
      maxVUs: 16,
    };
  }
  if (cfg.mutationsMix) {
    scenarios.mutations = {
      executor: 'constant-arrival-rate',
      exec: 'mutationsTick',
      rate: cfg.mutationsRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 3,
      maxVUs: 12,
    };
  }
  if (cfg.semanticMix) {
    scenarios.search_semantic_paged = {
      executor: 'constant-arrival-rate',
      exec: 'searchSemanticPagedTick',
      rate: cfg.searchSemanticRpm,
      timeUnit: '1m',
      duration: `${cfg.durationS}s`,
      preAllocatedVUs: 3,
      maxVUs: 10,
    };
  }

  return {
    insecureSkipTLSVerify: true,
    scenarios,
    thresholds: {
      chat_delivery_ms: ['p(95)<250'],
      chat_send_failures: ['count==0'],
      ws_connect_errors: ['count==0'],
      portal_counters_ms: ['p(95)<200'],
      portal_counters_failures: ['count==0'],
      portal_lists_ms: ['p(95)<350'],
      portal_lists_failures: ['count==0'],
      portal_widgets_ms: ['p(95)<350'],
      portal_widgets_failures: ['count==0'],
      search_instant_ms: ['p(95)<300'],
      search_instant_failures: ['count==0'],
      ...(cfg.uploadsMix
        ? { portal_upload_failures: ['count==0'], portal_media_failures: ['count==0'] }
        : {}),
      ...(cfg.mutationsMix ? { portal_mutation_failures: ['count==0'] } : {}),
      ...(cfg.semanticMix ? { search_semantic_failures: ['count==0'] } : {}),
    },
  };
}
