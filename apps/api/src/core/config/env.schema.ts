import { isIP } from 'node:net';
import { z } from 'zod';

import { DATABASE_POOL_DEFAULTS } from './database-pool.config.js';

/** Доверенные хопы по умолчанию: loopback + link-local + приватные сети (RFC 1918, fc00::/7). */
export const DEFAULT_TRUST_PROXY = 'loopback,linklocal,uniquelocal';

const TRUST_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** Элемент списка trustProxy: имя диапазона proxy-addr, IP или IP/префикс. */
function isTrustProxyItem(item: string): boolean {
  if (TRUST_PROXY_NAMES.has(item)) return true;
  const [ip, prefix, ...rest] = item.split('/');
  const family = ip ? isIP(ip) : 0;
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return isIP(prefix) === 4 && family === 4; // маска 255.255.0.0
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * TRUST_PROXY → значение Fastify `trustProxy`: boolean или строка-список
 * (Fastify сам режет её по запятой в proxy-addr compile). Хоп-счётчик
 * (число) не поддерживаем: Fastify 5 трактует его fail-closed (не проверяет
 * ближайший хоп). null — невалидно.
 */
export function parseTrustProxy(raw: string): boolean | string | null {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  const items = value.split(',').map((item) => item.trim());
  if (items.length === 0 || !items.every((item) => item.length > 0 && isTrustProxyItem(item))) {
    return null;
  }
  return items.join(',');
}

/** IANA-пояс проверяется движком Intl: опечатка в env падает на старте. */
function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Признаки незаменённых шаблонных секретов из `.env.example` (OPS-02). */
const PLACEHOLDER_SECRET_RE = /замените-на-|сгенерируйте-случайную-строку|change-?me|placeholder/i;

/** Проверяет, не содержит ли секрет незаменённый плейсхолдер из шаблона. */
function looksLikePlaceholder(value: string | undefined): boolean {
  return typeof value === 'string' && PLACEHOLDER_SECRET_RE.test(value);
}

/** Пустая строка из compose (`${VAR:-}`) трактуется как undefined (#580). */
const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Проверяет, что строка является https:// URL (строго защищённый транспорт). */
function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Проверяет, что строка является http:// или https:// URL (защита от file://, ftp:// и т.п.). */
function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Валидация env при старте (config-no-secrets: fail-fast, без секретов в коде).
 * Вызывается в main.ts до создания приложения: кривое окружение = понятная
 * ошибка сразу, а не TypeError в рантайме (опыт NormaCore, issue #2).
 */
const envSchema = z
  .object({
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z.url({ protocol: /^postgresql?$/ }),
    /** Пул соединений api с PG (AUD-022): размер, ожидание соединения,
     *  простой и таймаут запроса (мс). Умолчания — database-pool.config.ts;
     *  точный подбор под нагрузку — #473. */
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(DATABASE_POOL_DEFAULTS.max),
    DATABASE_POOL_CONNECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .default(DATABASE_POOL_DEFAULTS.connectionTimeoutMillis),
    DATABASE_POOL_IDLE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .default(DATABASE_POOL_DEFAULTS.idleTimeoutMillis),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .default(DATABASE_POOL_DEFAULTS.statementTimeoutMs),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Секрет подписи access-JWT (auth); ≥ 32 символов, только из env. */
    JWT_SECRET: z.string().min(32),
    /** Ключ шифрования секретов в БД (ключи LLM-провайдеров, ADR-0044).
     *  Не задан — ключ выводится HKDF из `JWT_SECRET` (тогда смена
     *  JWT_SECRET обесценивает сохранённые ключи провайдеров).
     *  Пустая строка из compose (`${SECRETS_ENCRYPTION_KEY:-}`) = «не задано»:
     *  иначе установка без переменной роняет api на старте (ловушка та же,
     *  что у OFFICE_JWT_SECRET, #580). */
    SECRETS_ENCRYPTION_KEY: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /** TTL access-токена, секунды (канон: 900 = 15 минут). */
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    /** TTL refresh-сессии, дни (канон: 30, скользящая ротация). */
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    /** Secure-флаг refresh-cookie; по умолчанию — NODE_ENV=production. */
    COOKIE_SECURE: z.stringbool().optional(),
    /** Общий IP-rate-limit (запросов/мин). Дефолт 3000: офис за NAT — один IP
     *  на ~170 человек, каждое WS-событие = рефеч; 300/мин душили бы пилот
     *  (вердикт владельца 25.09, раунд 2 #104). Брутфорс-логин защищён отдельно
     *  (Redis-счётчик AuthService), k6 поднимает планку выше через env. */
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(3000),
    /** Каким хопам верить X-Forwarded-* (Fastify `trustProxy`, @fastify/proxy-addr):
     *  `true`/`false` или список через запятую из имён `loopback`/`linklocal`/
     *  `uniquelocal` и IP/CIDR. Дефолт — только приватные/локальные хопы: прод
     *  api за nginx в docker-сети (приватный адрес) видит реальный IP как
     *  раньше, а прямой клиент с публичного адреса подделать XFF не может
     *  (обход per-IP rate-limit, грязный IP в аудите). */
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((raw, ctx) => {
        // Пустая строка (`TRUST_PROXY=` из шаблона) = не задано → дефолт.
        const parsed = parseTrustProxy(raw?.trim() ? raw : DEFAULT_TRUST_PROXY);
        if (parsed === null) {
          ctx.addIssue({
            code: 'custom',
            message: 'true | false | список loopback/linklocal/uniquelocal/IP/CIDR через запятую',
          });
          return z.NEVER;
        }
        return parsed;
      }),
    /** Файловое хранилище (#57, ADR-0013): MinIO/S3. Endpoint — по умолчанию
     *  host-dev (compose публикует MinIO на 127.0.0.1); в docker api получает
     *  STORAGE_ENDPOINT=nodus_minio из compose. */
    STORAGE_ENDPOINT: z.string().min(1).default('127.0.0.1'),
    STORAGE_PORT: z.coerce.number().int().min(1).max(65535).default(9000),
    STORAGE_USE_SSL: z.stringbool().optional(),
    STORAGE_BUCKET: z.string().min(3).max(63).default('nodus-files'),
    STORAGE_ACCESS_KEY: z.string().min(3),
    STORAGE_SECRET_KEY: z.string().min(8),
    /** Секрет подписи ссылок отдачи файлов (HMAC, ADR-0013); ≠ JWT_SECRET. */
    STORAGE_URL_SECRET: z.string().min(32),
    /** TTL подписи ссылок отдачи, секунды (24 ч: кэш браузера + рефечи ленты). */
    STORAGE_URL_TTL_SECONDS: z.coerce.number().int().min(60).default(86_400),
    /** Периодическая уборка брошенных multipart-загрузок (#715): порог возраста
     *  (часы) — незавершённая загрузка старше отменяется; запас больше
     *  максимального времени жизни честной загрузки на медленном канале. */
    STORAGE_STALE_UPLOAD_AGE_HOURS: z.coerce.number().int().min(1).default(24),
    /** Период прохода уборки брошенных загрузок, часы (раз в сутки). */
    STORAGE_STALE_UPLOAD_INTERVAL_HOURS: z.coerce.number().int().min(1).default(24),
    /** Движок офисного просмотра ONLYOFFICE (#138): выключен, пока не поднят
     *  контейнер документ-сервера (compose profile `office`). */
    OFFICE_ENABLED: z.stringbool().optional(),
    /** Правка в редакторе — отдельный флаг (пилот: сначала просмотр). */
    OFFICE_EDIT_ENABLED: z.stringbool().optional(),
    /** Общий секрет JWT с документ-сервером (требуется при OFFICE_ENABLED).
     *  Пустая строка из compose (`${OFFICE_JWT_SECRET:-}`) = «не задано»:
     *  иначе выключенный офис роняет api на старте (#580). */
    OFFICE_JWT_SECRET: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /** Как api обращается к документ-серверу (скачивание сохранённых файлов). */
    OFFICE_INTERNAL_URL: z.url().default('http://127.0.0.1:3013'),
    /** Как документ-сервер обращается к api (document.url + callbackUrl):
     *  внутренний адрес сети, НЕ браузерный origin. */
    OFFICE_API_INTERNAL_URL: z.url().default('http://127.0.0.1:3001'),
    /** Потолок размера файла на открытие в редакторе (50 МБ: гигантские листы
     *  открываются карточкой скачивания — спека #138). */
    OFFICE_MAX_VIEW_BYTES: z.coerce.number().int().min(1).default(52_428_800),
    /** Часовой пояс компании (#55, F7): границы года нумерации и дата
     *  регистрации писем. IANA-имя, проверяется Intl при старте. */
    COMPANY_TIMEZONE: z
      .string()
      .default('Europe/Minsk')
      .refine(isValidTimeZone, 'IANA-пояс, например Europe/Minsk'),
    /** «Важные сообщения» (#100): интервал повторных напоминаний, секунды
     *  (канон Mattermost persistent: 300 = 5 мин). Тесты/live-приёмка сжимают. */
    NOTIFY_URGENT_REPEAT_SEC: z.coerce.number().int().min(1).default(300),
    /** Потолок повторов важного, секунды (ревизия 05.10: 3600 = час, пуш каждые 5 мин × 12). */
    NOTIFY_URGENT_MAX_SEC: z.coerce.number().int().min(2).default(3600),
    /** Суточный лимит «важных сообщений» на отправителя (C5; дисциплину
     *  даёт лимит, не иерархия — вердикт 30.09). */
    NOTIFY_URGENT_DAILY_LIMIT: z.coerce.number().int().min(1).default(3),
    /** Потолок участников беседы для «важного сообщения» (C10, I8). */
    NOTIFY_URGENT_GROUP_MAX: z.coerce.number().int().min(2).default(20),
    /** Десктоп-оболочка (#254): имя сервера на экране подключения клиента. */
    NODUS_SERVER_NAME: z.string().min(1).max(120).default('Nodus'),
    /** Минимальная версия оболочки (semver); 0.0.0 — без ограничения. */
    NODUS_MIN_SHELL_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'формат major.minor.patch')
      .default('0.0.0'),
    /** Локальная транскрибация голосовых сообщений (STT, #1241, профиль `ai-stt`):
     *  выключена по умолчанию, портал целиком работоспособен без GPU (I10). */
    STT_ENABLED: z.stringbool().optional(),
    /** Внутренний адрес OpenAI-совместимого STT-сервера (`stt` в `nodus_internal`,
     *  только схемы `http:`/`https:`). Пустая строка из compose трактуется как дефолт (#580). */
    STT_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://stt:9007'),
    /** Bearer-токен доступа к локальному STT-серверу (≥ 16 символов, обязателен при STT_ENABLED). */
    STT_AUTH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    /** Имя модели распознавания, передаваемое в `POST /v1/audio/transcriptions`. */
    STT_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(120).optional())
      .default('gigaam-v3-e2e-ctc'),
    /** Таймаут HTTP-запроса транскрибации (мс): запас под холодный старт + 15 мин аудио. */
    STT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(90_000),
    /** Максимальная длительность голосового на авто-расшифровку (мс; вердикт: 15 мин). */
    STT_MAX_DURATION_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(900_000),

    /** Локальный OCR сканов и вложений (#1246, профиль `ai-ocr`):
     *  выключен по умолчанию, портал полностью работает без OCR-контейнера (I10). */
    OCR_ENABLED: z.stringbool().optional(),
    /** Внутренний адрес локального OCR-сервиса (`ocr` в `nodus_internal`). */
    OCR_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://ocr:9008'),
    /** Bearer-токен доступа к локальному OCR-серверу (≥ 16 символов, обязателен при OCR_ENABLED). */
    OCR_AUTH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    /** Таймаут одного HTTP-запроса пачки OCR (мс). */
    OCR_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(180_000),
    /** Параллелизм BullMQ-воркера `file-ocr` (по умолчанию 1 — не перегружаем CPU/RAM). */
    OCR_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
    /** Макс. число страниц PDF для фонового OCR (остальные не перегружают очередь). */
    OCR_MAX_PAGES: z.coerce.number().int().min(1).max(500).default(100),
    /** Макс. размер файла в байтах для фонового OCR (по умолчанию 120 МБ под тяжёлые сканы). */
    OCR_MAX_FILE_BYTES: z.coerce
      .number()
      .int()
      .min(1_048_576)
      .max(250 * 1024 * 1024)
      .default(120 * 1024 * 1024),
    /** Размер пачки страниц хвоста многостраничного PDF. */
    OCR_CHUNK_SIZE: z.coerce.number().int().min(1).max(20).default(6),
    /** Сколько первых страниц скана идут в Fast-Track с высшим приоритетом (шапка/реквизиты). */
    OCR_FAST_TRACK_PAGES: z.coerce.number().int().min(1).max(10).default(2),
    /** Настраиваемый приоритет BullMQ для вложений писем (меньше = выше приоритет). */
    OCR_PRIORITY_LETTER: z.coerce.number().int().min(1).max(100).default(1),
    /** Настраиваемый приоритет BullMQ для документов задач/проектов/БЗ. */
    OCR_PRIORITY_DOCUMENT: z.coerce.number().int().min(1).max(100).default(5),
    /** Настраиваемый приоритет BullMQ для PDF/DOCX в чатах и чатах задач (#1250). */
    OCR_PRIORITY_CHAT_DOC: z.coerce.number().int().min(1).max(100).default(8),
    /** Настраиваемый приоритет BullMQ для хвоста многостраничных документов (стр. 3..N). */
    OCR_PRIORITY_TAIL: z.coerce.number().int().min(1).max(100).default(10),
    /** Настраиваемый приоритет BullMQ для картинок/скриншотов чатов (только при простое, #1250). */
    OCR_PRIORITY_CHAT_IMAGE: z.coerce.number().int().min(1).max(100).default(20),
    /** Флаг включения фонового OCR для вложений чатов без отключения писем и БЗ (#1250). */
    OCR_CHAT_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()).default(true),
    /** Включает локальный семантический поиск и фоновую векторизацию `search_chunks` (#1251). */
    SEARCH_SEMANTIC_ENABLED: z
      .preprocess(emptyToUndefined, z.stringbool().optional())
      .default(false),
    /** Базовый URL OpenAI-совместимого сервиса эмбеддингов (`nodus-embed` в `nodus_internal`). */
    EMBEDDING_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://nodus-embed:8081'),
    /** Опциональный Bearer-ключ для сервиса эмбеддингов (пусто = без заголовка в `nodus_internal`, если задан — ≥ 16 символов). */
    EMBEDDING_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    /** Имя активной модели эмбеддингов (пишется в `search_chunks.embedding_model`). */
    EMBEDDING_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
      .default('Qwen3-Embedding-4B-Q4_K_M'),
    /** Размерность вектора Matryoshka (фиксирована `1024` под `halfvec(1024)`). */
    EMBEDDING_DIM: z.coerce.number().int().min(64).max(4096).default(1024),
    /** Инструкция Qwen3-Embedding, добавляемая ТОЛЬКО на запросах (`embedQuery`), не на документах. */
    EMBEDDING_QUERY_INSTRUCTION: z
      .preprocess(emptyToUndefined, z.string().max(1000).optional())
      .default(
        'Instruct: Given a corporate portal search query in Russian or English, retrieve relevant documents, tasks, correspondence, knowledge base articles and messages\\nQuery: ',
      ),
    /** Таймаут одного фонового батч-запроса эмбеддингов (мс; запас под длинные чанки на одной GPU, #1262). */
    EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(45_000),
    /** Размер микро-батча чанков в одном HTTP-вызове `/v1/embeddings` (1–2 чанка освобождают GPU под Ctrl+K, #1262). */
    EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(2),
    /** Интерактивный таймаут эмбеддинга запроса в горячем пути Умного поиска `Ctrl+K` (мс, #1262). */
    SEARCH_SEMANTIC_EMBED_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
    /** Базовый URL локального кросс-энкодера реранкера (`nodus-rerank` в `nodus_internal`). */
    RERANKER_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://nodus-rerank:8082'),
    /** Опциональный Bearer-ключ для сервиса реранкера (если задан — ≥ 16 символов). */
    RERANKER_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    /** Имя модели кросс-энкодера (`BAAI/bge-reranker-v2-m3`, encoder-only, Apache 2.0). */
    RERANKER_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
      .default('bge-reranker-v2-m3-Q8_0'),
    /** Таймаут реранкера в горячем пути `Ctrl+K` (мс; с graceful fallback, #1262). */
    RERANKER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(6_000),
    /** Web Push уведомления на телефоны (iOS/Android PWA, #1283): выключены по умолчанию (I11). */
    WEB_PUSH_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()).default(false),
    /** Публичный VAPID-ключ (base64url, RFC 8292), отдаётся клиенту для подписки браузера. */
    WEB_PUSH_VAPID_PUBLIC_KEY: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    /** Приватный VAPID-ключ подписи push-запросов (хранится только в .env сервера). */
    WEB_PUSH_VAPID_PRIVATE_KEY: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    /** Идентификатор отправителя VAPID (`mailto:admin@nodus.by` или `https://nodus.by`, RFC 8292). */
    WEB_PUSH_VAPID_SUBJECT: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((v) => v.startsWith('mailto:') || isHttpsUrl(v), 'Ожидается mailto:… или https://…')
        .optional(),
    ),
    /** Публичный origin портала (например `https://nodus.by`) для абсолютного `navigate` URL в Safari Declarative Web Push. */
    WEB_PUSH_PUBLIC_ORIGIN: z.preprocess(
      emptyToUndefined,
      z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
    ),
  })
  .refine((env) => !env.OFFICE_ENABLED || Boolean(env.OFFICE_JWT_SECRET), {
    message: 'OFFICE_JWT_SECRET обязателен при OFFICE_ENABLED',
    path: ['OFFICE_JWT_SECRET'],
  })
  .refine((env) => !env.STT_ENABLED || Boolean(env.STT_AUTH_TOKEN), {
    message: 'STT_AUTH_TOKEN (≥ 16 символов) обязателен при STT_ENABLED',
    path: ['STT_AUTH_TOKEN'],
  })
  .refine((env) => !env.OCR_ENABLED || Boolean(env.OCR_AUTH_TOKEN), {
    message: 'OCR_AUTH_TOKEN (≥ 16 символов) обязателен при OCR_ENABLED',
    path: ['OCR_AUTH_TOKEN'],
  })
  .refine(
    (env) =>
      !env.WEB_PUSH_ENABLED ||
      (Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY) &&
        Boolean(env.WEB_PUSH_VAPID_PRIVATE_KEY) &&
        Boolean(env.WEB_PUSH_VAPID_SUBJECT)),
    {
      message:
        'WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY и WEB_PUSH_VAPID_SUBJECT обязательны при WEB_PUSH_ENABLED',
      path: ['WEB_PUSH_VAPID_PRIVATE_KEY'],
    },
  )
  .superRefine((env, ctx) => {
    // OPS-02: в production запрещаем запуск с незаменёнными плейсхолдерами из `.env.example`
    // и с совпадающими секретами JWT и подписи файловых ссылок.
    if (env.NODE_ENV !== 'production') return;
    const secretFields = [
      'DATABASE_URL',
      'REDIS_URL',
      'JWT_SECRET',
      'SECRETS_ENCRYPTION_KEY',
      'STORAGE_SECRET_KEY',
      'STORAGE_URL_SECRET',
      'OFFICE_JWT_SECRET',
      'STT_AUTH_TOKEN',
      'OCR_AUTH_TOKEN',
      'EMBEDDING_API_KEY',
      'RERANKER_API_KEY',
      'WEB_PUSH_VAPID_PRIVATE_KEY',
    ] as const;
    for (const key of secretFields) {
      const value = env[key];
      if (value && looksLikePlaceholder(value)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'в production нельзя использовать шаблонный плейсхолдер из .env.example',
        });
      }
    }
    if (env.JWT_SECRET === env.STORAGE_URL_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_URL_SECRET'],
        message: 'в production STORAGE_URL_SECRET должен отличаться от JWT_SECRET',
      });
    }
    if (env.WEB_PUSH_PUBLIC_ORIGIN && !isHttpsUrl(env.WEB_PUSH_PUBLIC_ORIGIN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_PUSH_PUBLIC_ORIGIN'],
        message: 'в production WEB_PUSH_PUBLIC_ORIGIN обязан начинаться с https://',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Парсит process.env; при ошибке бросает с перечнем невалидных переменных. */
export function validateEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Невалидное окружение: ${problems}`);
  }
  return result.data;
}
