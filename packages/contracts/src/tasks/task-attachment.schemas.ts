import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/**
 * Контракты файлов карточки задачи (#495): лимиты загрузки, источник вызова
 * (создание задачи vs уже открытая карточка) и DTO вложения в `TaskDetail`.
 */

/** Пределы вложений одной задачи (вердикты В5, В8 от 15.12.2026; #1848 — файлы итога). */
export const TASK_ATTACHMENT_LIMITS = {
  /** Максимум файлов на одну задачу (блок «Файлы» под описанием). */
  maxFiles: 20,
  /** Максимум прямых файлов на один итог задачи (#1848). */
  maxResultFiles: 20,
  /** Максимум размера одного файла (200 МиБ). */
  maxFileBytes: 200 * 1024 * 1024,
  /** Порог прямого рендера миниатюры <img> в плитке карточки (10 МиБ). */
  imageThumbMaxBytes: 10 * 1024 * 1024,
} as const;

/** Серверная классификация маршрута просмотрщика (mime клиента не доверяем). */
export const taskAttachmentPreviewKindSchema = z.enum(['office', 'pdf', 'image', 'video', 'file']);
export type TaskAttachmentPreviewKind = z.infer<typeof taskAttachmentPreviewKindSchema>;

/** Контекст загрузки вложения: при создании задачи и в итоге чат молчит (`task_files_changed` не пишется), в карточке пишет тихую строку. */
export const taskAttachmentUploadSourceSchema = z.enum(['create', 'card', 'result']);
export type TaskAttachmentUploadSource = z.infer<typeof taskAttachmentUploadSourceSchema>;

/** Вложение карточки задачи в `TaskDetail.attachments` и в ответе `POST /tasks/:id/attachments`. */
export const taskAttachmentSchema = z.object({
  id: z.uuid(),
  /** Идентификатор файла в модуле `files` (подписанные ссылки, ONLYOFFICE, версии). */
  fileId: z.uuid(),
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().min(0),
  previewKind: taskAttachmentPreviewKindSchema,
  /** Подписанная ссылка на скачивание/просмотр файла (TTL 30 мин). */
  url: z.string().min(1),
  /** Подписанная ссылка PDF-копии офисного документа (null, если не готова или не офис). */
  pdfUrl: z.string().nullable(),
  /** Кто загрузил файл в задачу. */
  uploadedBy: userRefSchema,
  /** Серверный флаг права удалить этот файл (автор при живом праве загрузки, постановщик, ответственный, руководство, админ; в закрытой задаче всегда false). */
  canDelete: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type TaskAttachment = z.infer<typeof taskAttachmentSchema>;
