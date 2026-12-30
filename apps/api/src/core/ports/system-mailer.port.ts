import type { MailDeliveryStatus } from '@nodus/contracts';

/** Вид системного письма для безопасного логирования без содержимого и токенов (#991, #1486, #2043). */
export type SystemMailKind =
  | 'invite'
  | 'invite_reissue'
  | 'admin_password_reset'
  | 'self_password_reset'
  | 'password_changed'
  | 'email_changed';

/** Сообщение для отправки через системный робот-ящик портала (#991). */
export interface SystemMailMessage {
  /** Служебная метка шаблона для логов (без PII и токенов). */
  kind: SystemMailKind;
  /** Нормализованный адрес получателя. */
  to: string;
  /** Тема письма (санитизируется от CRLF в транспорте). */
  subject: string;
  /** Текстовая версия письма. */
  text: string;
  /** HTML-версия письма. */
  html: string;
}

/**
 * Порт системной почты портала (I13, #991, #1486).
 * Использует независимый служебный робот-ящик (`SYSTEM_MAIL_*` + `APP_PUBLIC_URL`),
 * не зависит от ящика корреспонденции и флага `mail-reception`.
 * `send()` никогда не бросает исключение при отказе SMTP — возвращает типизированный статус.
 */
export interface SystemMailer {
  /** Готов ли системный канал отправки писем (конфиг/stub + валидный APP_PUBLIC_URL). */
  isAvailable(): boolean;
  /** Нормализованный публичный базовый URL портала без хвостового `/`, либо `null`. */
  publicUrl(): string | null;
  /** Отправляет письмо через системный ящик (с общим таймаутом и защитой вне прода). */
  send(message: SystemMailMessage): Promise<MailDeliveryStatus>;
}

/** DI-токен порта системной почты (`CoreMailModule`, `@Global()`). */
export const SYSTEM_MAILER = Symbol('SYSTEM_MAILER');
