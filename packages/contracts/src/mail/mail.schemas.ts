import { z } from 'zod';

/**
 * Контракты статуса доставки системных писем (#991, #1486).
 * Перечисление причин отказов безопасное: без сырых текстов стека,
 * адресов SMTP, паролей и одноразовых токенов (ADR-0054 §8).
 */
export const mailDeliveryReasonCodeSchema = z.enum([
  /** Почтовый сервер недоступен (сеть, DNS, TLS, 421). */
  'smtp_unavailable',
  /** Ошибка авторизации на почтовом сервере (EAUTH / 535). */
  'smtp_auth_failed',
  /** Сервер отклонил письмо или получателя (EENVELOPE / 5xx). */
  'smtp_rejected',
  /** Превышено время ожидания ответа SMTP. */
  'timeout',
  /** Неизвестная ошибка отправки. */
  'unknown',
]);

export type MailDeliveryReasonCode = z.infer<typeof mailDeliveryReasonCodeSchema>;

/**
 * Итог попытки отправки системного письма после коммита операции
 * (приглашение, перевыпуск, админский сброс пароля).
 */
export const mailDeliveryStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent') }),
  z.object({ status: z.literal('stub') }),
  z.object({ status: z.literal('not_configured') }),
  z.object({
    status: z.literal('failed'),
    reasonCode: mailDeliveryReasonCodeSchema,
  }),
]);

export type MailDeliveryStatus = z.infer<typeof mailDeliveryStatusSchema>;
