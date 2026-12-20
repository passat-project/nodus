import { Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import type { MailDeliveryReasonCode } from '@nodus/contracts';

import type { SmtpProfileCredentials } from './core-mail.config.js';

/** Явные сетевые таймауты SMTP-соединения (Nodemailer по умолчанию ждёт 2–10 мин!). */
export interface SmtpTransportTimeouts {
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  dnsTimeout: number;
}

/** Таймауты для синхронной системной почты (#991: быстрый ответ в HTTP-запросе). */
export const SYSTEM_SMTP_TIMEOUTS: SmtpTransportTimeouts = {
  connectionTimeout: 5_000,
  greetingTimeout: 5_000,
  socketTimeout: 10_000,
  dnsTimeout: 5_000,
};

/** Таймауты для фоновой отправки корреспонденции с вложениями до 50 МБ (#464). */
export const CORRESPONDENCE_SMTP_TIMEOUTS: SmtpTransportTimeouts = {
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 120_000,
  dnsTimeout: 10_000,
};

/**
 * Санитизация почтовых заголовков и адресов (защита от CRLF-инъекций):
 * удаляет `\r`, `\n` и нулевые байты, сжимает переводы строк в одиночный пробел.
 */
export function sanitizeMailHeader(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

/** Применяет `sanitizeMailHeader` ко всем ключам и значениям объекта доп. заголовков. */
export function sanitizeMailHeaders(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    const cleanKey = sanitizeMailHeader(key);
    if (!cleanKey) continue;
    result[cleanKey] = sanitizeMailHeader(val);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Переадресация писем в тестовый ящик вне прода (`MAIL_TEST_REDIRECT`, #464/#991).
 * В production возвращает исходных получателей и тему без изменений.
 */
export function applyNonProdRedirect(params: {
  isProduction: boolean;
  testRedirectTo: string | null;
  to: string[];
  cc?: string[];
  subject: string;
}): { to: string[]; cc?: string[]; subject: string } {
  const cleanTo = params.to.map(sanitizeMailHeader).filter(Boolean);
  const cleanCc = params.cc?.map(sanitizeMailHeader).filter(Boolean);
  const cleanSubject = sanitizeMailHeader(params.subject);

  const redirect =
    !params.isProduction && params.testRedirectTo
      ? sanitizeMailHeader(params.testRedirectTo)
      : null;
  if (!redirect) {
    return {
      to: cleanTo,
      ...(cleanCc && cleanCc.length > 0 ? { cc: cleanCc } : {}),
      subject: cleanSubject,
    };
  }
  return {
    to: [redirect],
    subject: sanitizeMailHeader(`[TEST → ${cleanTo.join(', ')}] ${cleanSubject}`),
  };
}

/** Извлекает безопасную диагностику SMTP-ошибки без текста писем, токенов и паролей. */
export function extractSmtpErrorMeta(error: unknown): {
  smtpCode?: string;
  responseCode?: number;
} {
  if (!error || typeof error !== 'object') return {};
  const record = error as { code?: unknown; responseCode?: unknown };
  return {
    ...(typeof record.code === 'string' ? { smtpCode: record.code } : {}),
    ...(typeof record.responseCode === 'number' ? { responseCode: record.responseCode } : {}),
  };
}

/**
 * Классифицирует ошибку Nodemailer / таймаута в безопасное перечисление `MailDeliveryReasonCode`.
 * Подтверждено Context7 (`/websites/nodemailer`, Error reference).
 */
export function classifySmtpError(error: unknown): MailDeliveryReasonCode {
  if (error instanceof Error && error.name === 'SystemMailTimeoutError') {
    return 'timeout';
  }
  const { smtpCode, responseCode } = extractSmtpErrorMeta(error);
  if (smtpCode === 'EAUTH' || responseCode === 535) return 'smtp_auth_failed';
  if (smtpCode === 'ETIMEDOUT') return 'timeout';
  if (
    smtpCode === 'ECONNECTION' ||
    smtpCode === 'ESOCKET' ||
    smtpCode === 'EDNS' ||
    smtpCode === 'ETLS' ||
    responseCode === 421
  ) {
    return 'smtp_unavailable';
  }
  if (smtpCode === 'EENVELOPE' || (typeof responseCode === 'number' && responseCode >= 500)) {
    return 'smtp_rejected';
  }
  return 'unknown';
}

/**
 * Общая фабрика низкоуровневых SMTP-транспортов Nodemailer для всех профилей (`core/mail`, #991).
 * Обеспечивает явные таймауты, выбор `secure` по порту 465 и опциональный `requireTLS`.
 */
@Injectable()
export class SmtpClientFactory {
  createTransport(profile: SmtpProfileCredentials, timeouts: SmtpTransportTimeouts): Transporter {
    const isImplicitTls = profile.port === 465;
    // Fail-closed STARTTLS (W17-18): на non-465 портах (587 и др.) шифрование
    // обязательно по умолчанию, если не передан явный opt-out `requireTls: false`.
    const requireTls = !isImplicitTls && profile.requireTls !== false;
    return nodemailer.createTransport({
      host: profile.host,
      port: profile.port,
      secure: isImplicitTls,
      ...(requireTls ? { requireTLS: true } : {}),
      auth: {
        user: profile.user,
        pass: profile.password,
      },
      connectionTimeout: timeouts.connectionTimeout,
      greetingTimeout: timeouts.greetingTimeout,
      socketTimeout: timeouts.socketTimeout,
      dnsTimeout: timeouts.dnsTimeout,
    });
  }
}
