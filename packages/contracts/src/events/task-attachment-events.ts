import { z } from 'zod';

/** Базовый конверт событий вложений задачи (#495). */
const taskAttachmentBaseSchema = z.object({
  taskId: z.uuid(),
  number: z.number().int().positive(),
  audience: z.array(z.uuid()),
});

/** Вложение добавлено в карточку задачи (#495): чат клеит пачку по `batchId` (кроме `silent: true`). */
export const taskAttachmentAddedPayloadSchema = taskAttachmentBaseSchema.extend({
  attachmentId: z.uuid(),
  fileId: z.uuid(),
  name: z.string().min(1).max(200),
  mime: z.string().min(1).max(128),
  size: z.number().int().min(0),
  batchId: z.uuid().optional(),
  /** true при создании задачи (до 5 мин автором) — системную строку в чат не пишем. */
  silent: z.boolean().optional(),
});
export type TaskAttachmentAddedPayload = z.infer<typeof taskAttachmentAddedPayloadSchema>;

/** Вложение удалено из карточки задачи или очищено из корзины (#495). */
export const taskAttachmentRemovedPayloadSchema = taskAttachmentBaseSchema.extend({
  attachmentId: z.uuid(),
  fileId: z.uuid(),
  /** Имя файла для тихой строки чата; может отсутствовать при `silent: true` (корзина/fallback). */
  name: z.string().min(1).max(200).optional(),
  /** true — событие без системной строки в чате (удаление из «Хранилища» или fallback без файла). */
  silent: z.boolean().optional(),
});
export type TaskAttachmentRemovedPayload = z.infer<typeof taskAttachmentRemovedPayloadSchema>;

/** Файл задачи обновлён: новая версия ONLYOFFICE или восстановление из корзины (#495). */
export const taskAttachmentUpdatedPayloadSchema = taskAttachmentBaseSchema.extend({
  fileId: z.uuid(),
  version: z.number().int().min(1),
  size: z.number().int().min(0),
});
export type TaskAttachmentUpdatedPayload = z.infer<typeof taskAttachmentUpdatedPayloadSchema>;
