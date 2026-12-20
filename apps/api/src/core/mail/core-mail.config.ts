import { Injectable, type InjectionToken } from '@nestjs/common';

import { parseBooleanEnv } from '../config/env-helpers.js';

/** Параметры SMTP-подключения одного почтового профиля. */
export interface SmtpProfileCredentials {
  host: string;
  port: number;
  user: string;
  password: string;
  /** Принудительный STARTTLS на порту 587 (fail-closed по умолчанию; `false` — явный opt-out). */
  requireTls?: boolean;
}

/** Токен внедрения конфигурации общего почтового слоя `core/mail` (#991). */
export const CORE_MAIL_CONFIG: InjectionToken = 'CORE_MAIL_CONFIG';

/** Дефолтный URL портала для `stub`-режима в `development`/`test`, если `APP_PUBLIC_URL` не задан. */
const DEV_FALLBACK_PUBLIC_URL = 'http://localhost:5173';

/**
 * Снимает окружающие кавычки dotenv-семантики (`"..."` или `'...'`):
 * в `.env` пароли с `$`/`#` оборачиваются в одинарные кавычки для Docker Compose,
 * а рантайм получает их сырыми строками (`#56`, `mail-reception.md`).
 */
export function unquoteEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length < 2) return trimmed;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Строгая валидация публичного URL портала (`APP_PUBLIC_URL`, защита от Host Header Injection).
 * В `production` разрешён строго `https://`; хвостовые `/` удаляются.
 */
export function parsePublicUrl(raw: string | undefined, isProduction: boolean): string | null {
  const value = unquoteEnvValue(raw);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (isProduction) {
      if (parsed.protocol !== 'https:') return null;
    } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    // Отбрасываем query/hash и хвостовые слэши для чистой склейки `${origin}${path}`.
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${basePath}`;
  } catch {
    return null;
  }
}

/**
 * Конфигурация системного почтового профиля (`SYSTEM_MAIL_*` + `APP_PUBLIC_URL`)
 * и общей политики безопасности вне прода (`#991`, `#1486`, ADR-0035).
 * Полностью независима от делового ящика корреспонденции (`MAIL_SMTP_*`) и флага `mail-reception`.
 */
@Injectable()
export class CoreMailConfig {
  /** Креды служебного робот-ящика (или `null`, если не заполнены). */
  readonly systemSmtp: SmtpProfileCredentials | null;
  /** Адрес отправителя системных писем (`SYSTEM_MAIL_FROM_ADDRESS`). */
  readonly systemFromAddress: string | null;
  /** Отображаемое имя отправителя (`SYSTEM_MAIL_FROM_NAME`, дефолт `Nodus`). */
  readonly systemFromName: string;
  /** Опциональный Reply-To для ответов сотрудников (`SYSTEM_MAIL_REPLY_TO`). */
  readonly systemReplyTo: string | null;
  /** Публичный URL портала для ссылок в письмах (`APP_PUBLIC_URL`). */
  readonly appPublicUrl: string | null;
  /** Явный stub-режим (`SYSTEM_MAIL_MODE=stub`, только вне production — W17-19). */
  readonly systemStub: boolean;
  /** Переадресация писем вне прода в единый тестовый ящик (`MAIL_TEST_REDIRECT`). */
  readonly testRedirectTo: string | null;
  /** Признак production-окружения. */
  readonly isProduction: boolean;
  /** Явное разрешение реальной отправки вне прода (`MAIL_SMTP_ALLOW_REAL=true`). */
  readonly allowRealInNonProd: boolean;

  constructor(source: NodeJS.ProcessEnv = process.env) {
    const nodeEnv = unquoteEnvValue(source.NODE_ENV) ?? process.env.NODE_ENV ?? 'development';
    this.isProduction = nodeEnv === 'production';

    const host = unquoteEnvValue(source.SYSTEM_MAIL_SMTP_HOST);
    const user = unquoteEnvValue(source.SYSTEM_MAIL_SMTP_USER);
    const password = unquoteEnvValue(source.SYSTEM_MAIL_SMTP_PASSWORD);
    const rawPort = Number(unquoteEnvValue(source.SYSTEM_MAIL_SMTP_PORT) ?? 587);
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 587;
    // Fail-closed STARTTLS (AppSec, W17-18): на порту 587 шифрование требуется по умолчанию.
    const requireTls = parseBooleanEnv(unquoteEnvValue(source.SYSTEM_MAIL_REQUIRE_TLS), true);

    this.systemSmtp = host && user && password ? { host, port, user, password, requireTls } : null;
    this.systemFromAddress = unquoteEnvValue(source.SYSTEM_MAIL_FROM_ADDRESS) || null;
    this.systemFromName = unquoteEnvValue(source.SYSTEM_MAIL_FROM_NAME) || 'Nodus';
    this.systemReplyTo = unquoteEnvValue(source.SYSTEM_MAIL_REPLY_TO) || null;
    // Полная независимость от ящика корреспонденции `MAIL_SMTP_MODE` и запрет stub в prod (W17-19).
    this.systemStub = !this.isProduction && unquoteEnvValue(source.SYSTEM_MAIL_MODE) === 'stub';
    this.testRedirectTo = unquoteEnvValue(source.MAIL_TEST_REDIRECT) || null;
    this.allowRealInNonProd = parseBooleanEnv(unquoteEnvValue(source.MAIL_SMTP_ALLOW_REAL), false);

    const parsedUrl = parsePublicUrl(source.APP_PUBLIC_URL, this.isProduction);
    // В dev/test при явном stub допускаем локальный fallback, в production URL обязателен.
    this.appPublicUrl =
      parsedUrl ?? (!this.isProduction && this.systemStub ? DEV_FALLBACK_PUBLIC_URL : null);
  }

  /**
   * Готовность системного почтового канала:
   * - в `stub` (dev/test или production с валидным `APP_PUBLIC_URL`): `appPublicUrl !== null`;
   * - в реальном режиме: заполнены SMTP-креды, `SYSTEM_MAIL_FROM_ADDRESS` и валидный `APP_PUBLIC_URL`.
   */
  get isSystemAvailable(): boolean {
    if (!this.appPublicUrl) return false;
    if (this.systemStub) return true;
    return this.systemSmtp !== null && this.systemFromAddress !== null;
  }

  /**
   * Безопасный stub-режим отправки вне прода (#464, #991):
   * в `development`/`test` реальные письма наружу не уходят без явного
   * `MAIL_TEST_REDIRECT` или `MAIL_SMTP_ALLOW_REAL=true`.
   */
  get useSafeStub(): boolean {
    if (this.systemStub) return true;
    if (this.isProduction) return false;
    return !this.testRedirectTo && !this.allowRealInNonProd;
  }
}
