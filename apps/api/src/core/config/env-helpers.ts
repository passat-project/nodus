import { isIP } from 'node:net';
import type { z } from 'zod';

/** Доверенные хопы по умолчанию: loopback + link-local + приватные сети (RFC 1918, fc00::/7). */
export const DEFAULT_TRUST_PROXY = 'loopback,linklocal,uniquelocal';

const TRUST_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** Признаки незаменённых шаблонных секретов из `.env.example` (OPS-02). */
const PLACEHOLDER_SECRET_RE = /замените-на-|сгенерируйте-случайную-строку|change-?me|placeholder/i;

/** Истинные строковые значения булевых env — синхронно с `z.stringbool()` (W17-17). */
const BOOL_TRUE = new Set(['1', 'true', 'yes', 'on', 'y', 'enabled']);
/** Ложные строковые значения булевых env — синхронно с `z.stringbool()` (W17-17). */
const BOOL_FALSE = new Set(['0', 'false', 'no', 'off', 'n', 'disabled']);

/**
 * Единый разбор булевых переменных окружения, согласованный с `z.stringbool()` (W17-17).
 * Исключает рассинхрон между стартовой валидацией (`validateEnv`) и чтением `process.env`
 * в модульных конфигах (`COOKIE_SECURE=1`, `STORAGE_USE_SSL=yes`, `OFFICE_ENABLED=TRUE`).
 */
export function parseBooleanEnv(value: string | undefined, defaultValue: boolean): boolean {
  if (typeof value !== 'string') return defaultValue;
  const normalized = unquoteRaw(value).toLowerCase();
  if (!normalized) return defaultValue;
  if (BOOL_TRUE.has(normalized)) return true;
  if (BOOL_FALSE.has(normalized)) return false;
  return defaultValue;
}

/** Снимает окружающие парные кавычки dotenv (`"..."` или `'...'`) и обрезает пробелы. */
export function unquoteRaw(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/** Пустая строка из compose (`${VAR:-}`) трактуется как undefined (#580). */
export const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Снимает парные кавычки dotenv и превращает пустую строку в undefined (для почтовых env). */
export const unquoteOrUndefined = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const unquoted = unquoteRaw(value).trim();
  return unquoted === '' ? undefined : unquoted;
};

/** Элемент списка trustProxy: имя диапазона proxy-addr, IP или IP/префикс. */
function isTrustProxyItem(item: string): boolean {
  if (TRUST_PROXY_NAMES.has(item)) return true;
  const [ip, prefix, ...rest] = item.split('/');
  const family = ip ? isIP(ip) : 0;
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return isIP(prefix) === 4 && family === 4;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/** Преобразует TRUST_PROXY в значение Fastify `trustProxy` или null при ошибке формата. */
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
export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Проверяет, не содержит ли секрет незаменённый плейсхолдер из шаблона. */
export function looksLikePlaceholder(value: string | undefined): boolean {
  return typeof value === 'string' && PLACEHOLDER_SECRET_RE.test(value);
}

/** Проверяет, что строка является https:// URL (строго защищённый транспорт). */
export function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Проверяет, что строка является http:// или https:// URL (защита от file://, ftp:// и т.п.). */
export function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Проверяет, указывает ли хост на локальный loopback (разрешён локальный SMTP-релей без TLS). */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/** Минимальный набор полей окружения для строгих production-проверок (`OPS-02`, W17-17..19). */
export interface ProdEnvCheckInput {
  NODE_ENV: 'development' | 'test' | 'production';
  DATABASE_URL: string;
  REDIS_URL: string;
  JWT_SECRET: string;
  SECRETS_ENCRYPTION_KEY?: string;
  STORAGE_SECRET_KEY: string;
  STORAGE_URL_SECRET: string;
  OFFICE_JWT_SECRET?: string;
  STT_AUTH_TOKEN?: string;
  OCR_AUTH_TOKEN?: string;
  EMBEDDING_API_KEY?: string;
  RERANKER_API_KEY?: string;
  WEB_PUSH_VAPID_PRIVATE_KEY?: string;
  WEB_PUSH_PUBLIC_ORIGIN?: string;
  COOKIE_SECURE?: boolean;
  APP_PUBLIC_URL?: string;
  SYSTEM_MAIL_SMTP_HOST?: string;
  SYSTEM_MAIL_SMTP_PASSWORD?: string;
  SYSTEM_MAIL_MODE?: 'stub' | 'smtp';
  SYSTEM_MAIL_REQUIRE_TLS: boolean;
  MAIL_IMAP_PASSWORD?: string;
  MAIL_SMTP_HOST?: string;
  MAIL_SMTP_PASSWORD?: string;
  MAIL_SMTP_MODE?: 'stub' | 'smtp';
  MAIL_SMTP_REQUIRE_TLS: boolean;
}

/**
 * Продовые инварианты окружения (`OPS-02`, W17-17, W17-18, W17-19):
 * - запрет плейсхолдеров из `.env.example` во всех секретах (включая почту);
 * - запрет совпадения `STORAGE_URL_SECRET` с `JWT_SECRET`;
 * - запрет `COOKIE_SECURE=false` в production;
 * - запрет `SYSTEM_MAIL_MODE=stub` / `MAIL_SMTP_MODE=stub` в production;
 * - запрет отключения STARTTLS на не-loopback SMTP-хостах в production;
 * - строго `https://` для `APP_PUBLIC_URL` и `WEB_PUSH_PUBLIC_ORIGIN`.
 */
export function validateProdEnv(env: ProdEnvCheckInput, ctx: z.RefinementCtx): void {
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
    'SYSTEM_MAIL_SMTP_PASSWORD',
    'MAIL_IMAP_PASSWORD',
    'MAIL_SMTP_PASSWORD',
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

  if (
    env.OFFICE_JWT_SECRET &&
    (env.OFFICE_JWT_SECRET === env.JWT_SECRET || env.OFFICE_JWT_SECRET === env.STORAGE_URL_SECRET)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['OFFICE_JWT_SECRET'],
      message:
        'в production OFFICE_JWT_SECRET должен отличаться от JWT_SECRET и STORAGE_URL_SECRET',
    });
  }

  if (env.COOKIE_SECURE === false) {
    ctx.addIssue({
      code: 'custom',
      path: ['COOKIE_SECURE'],
      message: 'в production нельзя отключать Secure-флаг refresh-cookie (COOKIE_SECURE=false)',
    });
  }

  if (env.WEB_PUSH_PUBLIC_ORIGIN && !isHttpsUrl(env.WEB_PUSH_PUBLIC_ORIGIN)) {
    ctx.addIssue({
      code: 'custom',
      path: ['WEB_PUSH_PUBLIC_ORIGIN'],
      message: 'в production WEB_PUSH_PUBLIC_ORIGIN обязан начинаться с https://',
    });
  }

  if (env.APP_PUBLIC_URL && !isHttpsUrl(env.APP_PUBLIC_URL)) {
    ctx.addIssue({
      code: 'custom',
      path: ['APP_PUBLIC_URL'],
      message: 'в production APP_PUBLIC_URL обязан начинаться с https://',
    });
  }

  if (env.SYSTEM_MAIL_MODE === 'stub') {
    ctx.addIssue({
      code: 'custom',
      path: ['SYSTEM_MAIL_MODE'],
      message: 'в production запрещён режим SYSTEM_MAIL_MODE=stub',
    });
  }

  if (env.MAIL_SMTP_MODE === 'stub') {
    ctx.addIssue({
      code: 'custom',
      path: ['MAIL_SMTP_MODE'],
      message: 'в production запрещён режим MAIL_SMTP_MODE=stub',
    });
  }

  if (env.SYSTEM_MAIL_REQUIRE_TLS === false && !isLoopbackHost(env.SYSTEM_MAIL_SMTP_HOST)) {
    ctx.addIssue({
      code: 'custom',
      path: ['SYSTEM_MAIL_REQUIRE_TLS'],
      message:
        'в production запрещено отключать STARTTLS (SYSTEM_MAIL_REQUIRE_TLS=false) для внешнего SMTP',
    });
  }

  if (env.MAIL_SMTP_REQUIRE_TLS === false && !isLoopbackHost(env.MAIL_SMTP_HOST)) {
    ctx.addIssue({
      code: 'custom',
      path: ['MAIL_SMTP_REQUIRE_TLS'],
      message:
        'в production запрещено отключать STARTTLS (MAIL_SMTP_REQUIRE_TLS=false) для внешнего SMTP',
    });
  }
}
