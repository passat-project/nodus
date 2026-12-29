import { z } from 'zod';

import { parseCidrList } from '../http/cidr-matcher.js';
import { DATABASE_POOL_DEFAULTS } from './database-pool.config.js';
import {
  DEFAULT_TRUST_PROXY,
  emptyToUndefined,
  isHttpUrl,
  isHttpsUrl,
  isValidTimeZone,
  parseBooleanEnv,
  parseTrustProxy,
  unquoteOrUndefined,
  validateProdEnv,
} from './env-helpers.js';

export { DEFAULT_TRUST_PROXY, parseBooleanEnv, parseTrustProxy };

/**
 * Валидация env при старте (config-no-secrets: fail-fast, без секретов в коде).
 * Вызывается в main.ts до создания приложения: кривое окружение = понятная
 * ошибка сразу, а не TypeError в рантайме (опыт NormaCore, issue #2).
 */
const envSchema = z
  .object({
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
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
    /** Ключ шифрования секретов в БД (ключи LLM-провайдеров, ADR-0044). */
    SECRETS_ENCRYPTION_KEY: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    /** TTL access-токена, секунды (канон: 900 = 15 минут). */
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    /** TTL refresh-сессии, дни (канон: 30, скользящая ротация). */
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    /** Secure-флаг refresh-cookie; по умолчанию — NODE_ENV=production. */
    COOKIE_SECURE: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    /**
     * Доверенные подсети/IP для включения и работы «Режима администратора» (#2018):
     * CSV из IPv4/IPv6 CIDR или одиночных IP (например `172.16.0.0/12,10.0.0.0/8`).
     * Пустая строка разрешает включение с любого IP (dev/песочница; в production — warning).
     */
    ADMIN_ALLOWED_CIDRS: z
      .string()
      .optional()
      .default('')
      .superRefine((raw, ctx) => {
        const parsed = parseCidrList(raw);
        if (!parsed.ok) {
          ctx.addIssue({
            code: 'custom',
            message: `Некорректный IP/CIDR в ADMIN_ALLOWED_CIDRS: "${parsed.invalid}"`,
          });
        }
      }),
    /**
     * Email-адреса администраторов с серверным надзором (#2018): CSV-список.
     * Только эти сотрудники при активном «Режиме администратора» получают доступ
     * к чужим закрытым проектам (`project.view_secret`) и конфиденциальным письмам
     * (`correspondence.view_confidential`). Пусто — надзор никому не выдан.
     */
    ADMIN_SUPERVISION_EMAILS: z.string().optional().default(''),
    /** Явное включение публикации OpenAPI (`/api/docs*`); в production выключено по умолчанию (W17-14). */
    OPENAPI_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    /** Общий IP/user rate-limit (запросов/мин). Дефолт 3000 (офис за NAT). */
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(3000),
    /** Каким хопам верить X-Forwarded-* (Fastify `trustProxy`, @fastify/proxy-addr). */
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((raw, ctx) => {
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
    /** Файловое хранилище (#57, ADR-0013): SILO/S3. */
    STORAGE_ENDPOINT: z.string().min(1).default('127.0.0.1'),
    STORAGE_PORT: z.coerce.number().int().min(1).max(65535).default(9000),
    STORAGE_USE_SSL: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    STORAGE_BUCKET: z.string().min(3).max(63).default('nodus-files'),
    STORAGE_ACCESS_KEY: z.string().min(3),
    STORAGE_SECRET_KEY: z.string().min(8),
    /** Секрет подписи ссылок отдачи файлов (HMAC, ADR-0013); ≠ JWT_SECRET. */
    STORAGE_URL_SECRET: z.string().min(32),
    /** TTL подписи ссылок отдачи, секунды (24 ч). */
    STORAGE_URL_TTL_SECONDS: z.coerce.number().int().min(60).default(86_400),
    /** Уборка брошенных multipart-загрузок (#715). */
    STORAGE_STALE_UPLOAD_AGE_HOURS: z.coerce.number().int().min(1).default(24),
    STORAGE_STALE_UPLOAD_INTERVAL_HOURS: z.coerce.number().int().min(1).default(24),
    /** Движок офисного просмотра ONLYOFFICE (#138). */
    OFFICE_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    OFFICE_EDIT_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    OFFICE_JWT_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    OFFICE_INTERNAL_URL: z.url().default('http://127.0.0.1:3013'),
    OFFICE_API_INTERNAL_URL: z.url().default('http://127.0.0.1:3001'),
    OFFICE_MAX_VIEW_BYTES: z.coerce.number().int().min(1).default(52_428_800),
    /** Часовой пояс компании (#55, F7): границы года нумерации и дата регистрации писем. */
    COMPANY_TIMEZONE: z
      .string()
      .default('Europe/Minsk')
      .refine(isValidTimeZone, 'IANA-пояс, например Europe/Minsk'),
    /** «Важные сообщения» (#100). */
    NOTIFY_URGENT_REPEAT_SEC: z.coerce.number().int().min(1).default(300),
    NOTIFY_URGENT_MAX_SEC: z.coerce.number().int().min(2).default(3600),
    NOTIFY_URGENT_DAILY_LIMIT: z.coerce.number().int().min(1).default(3),
    NOTIFY_URGENT_GROUP_MAX: z.coerce.number().int().min(2).default(20),
    /** Серверное переопределение звука уведомлений для выбранных пользователей (#2017, опционально). */
    NOTIFY_CUSTOM_SOUND_USER_IDS: z.preprocess(emptyToUndefined, z.string().optional()),
    NOTIFY_CUSTOM_SOUND_SCOPE: z
      .preprocess(emptyToUndefined, z.enum(['urgent', 'all']).optional())
      .default('urgent'),
    NOTIFY_CUSTOM_SOUND_VOLUME: z.preprocess(
      emptyToUndefined,
      z.coerce.number().min(0.1).max(1).optional(),
    ),
    NOTIFY_CUSTOM_SOUND_UNTIL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((v) => !Number.isNaN(Date.parse(v)), 'Ожидается ISO-дата окончания')
        .optional(),
    ),
    NOTIFY_CUSTOM_SOUND_BASE64: z.preprocess(emptyToUndefined, z.string().optional()),
    /** Десктоп-оболочка (#254). */
    NODUS_SERVER_NAME: z.string().min(1).max(120).default('Nodus'),
    NODUS_MIN_SHELL_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'формат major.minor.patch')
      .default('0.0.0'),
    /** Публичный URL портала для ссылок в системных письмах и календаре (W17-19). */
    APP_PUBLIC_URL: z.preprocess(
      unquoteOrUndefined,
      z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
    ),
    /** Системная почта портала (#991, #1486, W17-18/W17-19). */
    SYSTEM_MAIL_SMTP_HOST: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    SYSTEM_MAIL_SMTP_PORT: z.preprocess(
      unquoteOrUndefined,
      z.coerce.number().int().min(1).max(65535).default(587),
    ),
    SYSTEM_MAIL_SMTP_USER: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    SYSTEM_MAIL_SMTP_PASSWORD: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    SYSTEM_MAIL_FROM_ADDRESS: z.preprocess(unquoteOrUndefined, z.email().optional()),
    SYSTEM_MAIL_FROM_NAME: z.preprocess(
      unquoteOrUndefined,
      z.string().min(1).max(120).default('Nodus'),
    ),
    SYSTEM_MAIL_REPLY_TO: z.preprocess(unquoteOrUndefined, z.email().optional()),
    SYSTEM_MAIL_MODE: z.preprocess(unquoteOrUndefined, z.enum(['stub', 'smtp']).optional()),
    SYSTEM_MAIL_REQUIRE_TLS: z.preprocess(
      unquoteOrUndefined,
      z.stringbool().optional().default(true),
    ),
    /** Почта модуля корреспонденции (#56, ADR-0035, W17-18/W17-19). */
    MAIL_IMAP_HOST: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_IMAP_PORT: z.preprocess(
      unquoteOrUndefined,
      z.coerce.number().int().min(1).max(65535).default(993),
    ),
    MAIL_IMAP_USER: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_IMAP_PASSWORD: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_POLL_MINUTES: z.preprocess(
      unquoteOrUndefined,
      z.coerce.number().int().min(1).max(1440).default(10),
    ),
    MAIL_SMTP_HOST: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_SMTP_PORT: z.preprocess(
      unquoteOrUndefined,
      z.coerce.number().int().min(1).max(65535).default(587),
    ),
    MAIL_SMTP_USER: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_SMTP_PASSWORD: z.preprocess(unquoteOrUndefined, z.string().min(1).optional()),
    MAIL_FROM: z.preprocess(unquoteOrUndefined, z.email().optional()),
    MAIL_FROM_ADDRESS: z.preprocess(unquoteOrUndefined, z.email().optional()),
    MAIL_SMTP_MODE: z.preprocess(unquoteOrUndefined, z.enum(['stub', 'smtp']).optional()),
    MAIL_TEST_REDIRECT: z.preprocess(unquoteOrUndefined, z.email().optional()),
    MAIL_SMTP_ALLOW_REAL: z.preprocess(unquoteOrUndefined, z.stringbool().optional()),
    MAIL_SMTP_REQUIRE_TLS: z.preprocess(
      unquoteOrUndefined,
      z.stringbool().optional().default(true),
    ),
    /** Разрешённые локальные хосты (host или host:port через запятую) для self-hosted LLM-провайдеров (Ollama/vLLM). */
    ASSISTANT_LOCAL_LLM_ALLOWLIST: z.preprocess(
      unquoteOrUndefined,
      z.string().max(1000).optional(),
    ),
    /** Локальная транскрибация голосовых сообщений (STT, #1241, профиль `ai-stt`). */
    STT_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    STT_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://stt:9007'),
    STT_AUTH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    STT_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(120).optional())
      .default('gigaam-v3-e2e-ctc'),
    STT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(90_000),
    STT_MAX_DURATION_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(900_000),
    /** Локальный OCR сканов и вложений (#1246, профиль `ai-ocr`). */
    OCR_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()),
    OCR_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://ocr:9008'),
    OCR_AUTH_TOKEN: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    OCR_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(180_000),
    OCR_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
    OCR_MAX_PAGES: z.coerce.number().int().min(1).max(500).default(100),
    OCR_MAX_FILE_BYTES: z.coerce
      .number()
      .int()
      .min(1_048_576)
      .max(600 * 1024 * 1024)
      .default(500 * 1024 * 1024),
    OCR_MAX_IN_MEMORY_FILE_BYTES: z.coerce
      .number()
      .int()
      .min(1_048_576)
      .max(150 * 1024 * 1024)
      .default(120 * 1024 * 1024),
    OCR_STREAM_THRESHOLD_BYTES: z.coerce
      .number()
      .int()
      .min(1_048_576)
      .max(200 * 1024 * 1024)
      .default(50 * 1024 * 1024),
    OCR_AUTO_BACKFILL_ENABLED: z
      .preprocess(emptyToUndefined, z.stringbool().optional())
      .default(true),
    OCR_CHUNK_SIZE: z.coerce.number().int().min(1).max(20).default(6),
    OCR_FAST_TRACK_PAGES: z.coerce.number().int().min(1).max(10).default(2),
    OCR_PRIORITY_LETTER: z.coerce.number().int().min(1).max(100).default(1),
    OCR_PRIORITY_DOCUMENT: z.coerce.number().int().min(1).max(100).default(5),
    OCR_PRIORITY_CHAT_DOC: z.coerce.number().int().min(1).max(100).default(8),
    OCR_PRIORITY_TAIL: z.coerce.number().int().min(1).max(100).default(10),
    OCR_PRIORITY_CHAT_IMAGE: z.coerce.number().int().min(1).max(100).default(20),
    OCR_CHAT_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()).default(true),
    /** Локальный семантический поиск (#1251). */
    SEARCH_SEMANTIC_ENABLED: z
      .preprocess(emptyToUndefined, z.stringbool().optional())
      .default(false),
    EMBEDDING_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://nodus-embed:8081'),
    EMBEDDING_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    EMBEDDING_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
      .default('Qwen3-Embedding-4B-Q4_K_M'),
    EMBEDDING_DIM: z.coerce.number().int().min(64).max(4096).default(1024),
    EMBEDDING_QUERY_INSTRUCTION: z
      .preprocess(emptyToUndefined, z.string().max(1000).optional())
      .default(
        'Instruct: Given a corporate portal search query in Russian or English, retrieve relevant documents, tasks, correspondence, knowledge base articles and messages\\nQuery: ',
      ),
    EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(45_000),
    EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(2),
    SEARCH_SEMANTIC_EMBED_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
    RERANKER_BASE_URL: z
      .preprocess(
        emptyToUndefined,
        z.url().refine(isHttpUrl, 'Допустимы только схемы http:// или https://').optional(),
      )
      .default('http://nodus-rerank:8082'),
    RERANKER_API_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
    RERANKER_MODEL: z
      .preprocess(emptyToUndefined, z.string().min(1).max(160).optional())
      .default('bge-reranker-v2-m3-Q8_0'),
    RERANKER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(6_000),
    SEARCH_EMBED_MAX_BACKFILL_QUEUE: z.coerce.number().int().min(100).max(200_000).default(15_000),
    SEARCH_EMBED_AUTO_BACKFILL_ENABLED: z
      .preprocess(emptyToUndefined, z.stringbool().optional())
      .default(true),
    /** Web Push уведомления (#1283). */
    WEB_PUSH_ENABLED: z.preprocess(emptyToUndefined, z.stringbool().optional()).default(false),
    WEB_PUSH_VAPID_PUBLIC_KEY: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    WEB_PUSH_VAPID_PRIVATE_KEY: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    WEB_PUSH_VAPID_SUBJECT: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((v) => v.startsWith('mailto:') || isHttpsUrl(v), 'Ожидается mailto:… или https://…')
        .optional(),
    ),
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
  .superRefine((env, ctx) => validateProdEnv(env, ctx));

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
