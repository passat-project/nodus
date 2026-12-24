import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import {
  TASK_ATTACHMENT_LIMITS,
  taskAttachmentPreviewKindSchema,
} from './task-attachment.schemas.js';

/** Прямой файл, прикреплённый к результату задачи (#1848). */
export const taskResultFileSchema = z.object({
  id: z.uuid(),
  /** Идентификатор файла в модуле `files` (подписанные ссылки, ONLYOFFICE, просмотрщик). */
  fileId: z.uuid(),
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().min(0),
  previewKind: taskAttachmentPreviewKindSchema,
  /** Подписанная ссылка на просмотр/скачивание файла (TTL 30 мин). */
  url: z.string().min(1),
  /** Подписанная ссылка PDF-копии офисного документа (null, если не готова или не офис). */
  pdfUrl: z.string().nullable(),
});
export type TaskResultFile = z.infer<typeof taskResultFileSchema>;

/** Ревизия результата задачи (текущий — последний живой; правка и удаление — #1848). */
export const taskResultSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  /** Закреплённые сообщения чата задачи как часть результата. */
  messageIds: z.array(z.uuid()),
  /** Выбранные вложения этих сообщений (файлы/изображения/видео). Пусто —
   *  весь результат из сообщений (старые ревизии до выбора по файлам). */
  attachmentIds: z.array(z.uuid()),
  /** Прямые файлы результата (`file_id` вложений `task_attachments`, #1848). */
  fileIds: z.array(z.uuid()).default([]),
  /** Гидратированные прямые файлы результата с подписанными ссылками (#1848). */
  files: z.array(taskResultFileSchema).default([]),
  author: userRefSchema,
  createdAt: z.iso.datetime(),
  /** Время последнего редактирования итога (#1848); null — не редактировался. */
  updatedAt: z.iso.datetime().nullable().optional(),
  /** Может ли текущий пользователь редактировать этот итог (сервер — истина, I8). */
  canEdit: z.boolean().optional(),
  /** Может ли текущий пользователь удалить этот итог (сервер — истина, I8). */
  canDelete: z.boolean().optional(),
});
export type TaskResult = z.infer<typeof taskResultSchema>;

/** Тело создания новой записи результата задачи (#380, #965, #1848). */
export const taskResultCreateBodySchema = z.object({
  text: z.string().trim().max(5000),
  messageIds: z.array(z.uuid()).max(50).optional(),
  /** Вложения выбранных сообщений; пусто — все вложения этих сообщений. */
  attachmentIds: z.array(z.uuid()).max(100).optional(),
  /** Прямые файлы результата (`fileId` из `POST /tasks/:id/attachments` с `source=result`, #1848). */
  fileIds: z.array(z.uuid()).max(TASK_ATTACHMENT_LIMITS.maxResultFiles).optional(),
});
export type TaskResultCreateBody = z.infer<typeof taskResultCreateBodySchema>;

/** Редактирование существующей записи результата задачи (#1848). */
export const taskResultUpdateBodySchema = z
  .object({
    text: z.string().trim().max(5000).optional(),
    /** Обновлённый набор прямых файлов результата (`fileId`). */
    fileIds: z.array(z.uuid()).max(TASK_ATTACHMENT_LIMITS.maxResultFiles).optional(),
    /** Обновлённый набор выбранных вложений сообщений чата. */
    attachmentIds: z.array(z.uuid()).max(100).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type TaskResultUpdateBody = z.infer<typeof taskResultUpdateBodySchema>;

/** Ответ удаления записи результата: актуальный последний итог (или null) и новый счётчик (#1848). */
export const taskResultDeleteResponseSchema = z.object({
  result: taskResultSchema.nullable(),
  resultsCount: z.number().int().min(0),
});
export type TaskResultDeleteResponse = z.infer<typeof taskResultDeleteResponseSchema>;
