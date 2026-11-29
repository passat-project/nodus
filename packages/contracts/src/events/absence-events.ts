import { z } from 'zod';

/**
 * Каталог событий модуля «Отсутствия» (#1097; I9, каталог api-conventions.md).
 * Payload минимальный и без персональных подробностей — ни причины, ни
 * комментария: событие рассылается ВСЕМ сотрудникам (значки отсутствия видны
 * по всему порталу), а причина «Прогул» и комментарий — не для всех.
 * Клиент по событию перечитывает график и статусы через API, где сервер
 * применяет права зрителя.
 */
export const ABSENCE_EVENTS = {
  CREATED: 'absence.created',
  UPDATED: 'absence.updated',
  DELETED: 'absence.deleted',
} as const;

export type AbsenceEventType = (typeof ABSENCE_EVENTS)[keyof typeof ABSENCE_EVENTS];

/** События без `audience`: gateway рассылает их в presence-комнату (всем). */
export const ABSENCE_BROADCAST_EVENTS: readonly string[] = [
  ABSENCE_EVENTS.CREATED,
  ABSENCE_EVENTS.UPDATED,
  ABSENCE_EVENTS.DELETED,
];

export const absenceChangedPayloadSchema = z.object({
  absenceId: z.uuid(),
  /** Чьё отсутствие изменилось. */
  userId: z.uuid(),
});
export type AbsenceChangedPayload = z.infer<typeof absenceChangedPayloadSchema>;
