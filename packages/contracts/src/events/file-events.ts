import { z } from 'zod';

import { fileTextKindSchema, fileTextOcrStatusSchema } from '../files/file-text.schemas.js';
import { storageDeleteReasonSchema } from '../storage/storage-admin.schemas.js';

/**
 * Каталог доменных событий модуля files (I9: каждое событие — в `events`
 * через outbox; префикс = модуль-владелец в ед. числе).
 * - `file.version_created` — версии файлов из сохранений ONLYOFFICE (#138);
 * - `file.text_extracted` — извлечение текста / завершение шага фонового OCR (#1246);
 * - `file.text_purged` — удаление кэша текста и OCR-страниц при приватности/удалении (#1264, ADR-0050);
 * - `file.ocr_requested` — постановка файла в фоновый конвейер OCR (#1246, #1250);
 * - `file.trashed` — перемещение файлов в единую 30-дневную корзину (#1238);
 * - `file.restored` — восстановление файлов из корзины (#1238);
 * - `file.purged` — окончательное физическое удаление файлов из SILO и БД (#1238);
 * - `file.storage_notice` — мягкое уведомление сотрудника об объёме файлов (#1238).
 */
export const FILE_EVENTS = {
  VERSION_CREATED: 'file.version_created',
  TEXT_EXTRACTED: 'file.text_extracted',
  TEXT_PURGED: 'file.text_purged',
  OCR_REQUESTED: 'file.ocr_requested',
  TRASHED: 'file.trashed',
  RESTORED: 'file.restored',
  PURGED: 'file.purged',
  STORAGE_NOTICE: 'file.storage_notice',
} as const;

/** Тип сущности-источника для приоритетов BullMQ и правил фильтрации OCR (#1246, #1250). */
export const ocrSourceKindSchema = z.enum(['letter', 'document', 'chat_doc', 'chat_image']);
export type OcrSourceKind = z.infer<typeof ocrSourceKindSchema>;

/** Полезная нагрузка события запроса фонового OCR вложения. */
export const fileOcrRequestedPayloadSchema = z.object({
  fileId: z.uuid(),
  sourceKind: ocrSourceKindSchema,
});
export type FileOcrRequestedPayload = z.infer<typeof fileOcrRequestedPayloadSchema>;

/** Полезная нагрузка события создания новой версии файла из офисного редактора. */
export const fileVersionCreatedPayloadSchema = z.object({
  fileId: z.uuid(),
  /** Номер новой версии (≥ 2: v1 создаётся загрузкой, без события). */
  version: z.number().int().min(2),
  size: z.number().int().min(0),
  mime: z.string().min(1),
});
export type FileVersionCreatedPayload = z.infer<typeof fileVersionCreatedPayloadSchema>;

/** Событие готовности текста файла (нативного и/или OCR, #1246) для переиндексации поиска. */
export const fileTextExtractedPayloadSchema = z.object({
  fileId: z.uuid(),
  version: z.number().int().min(1),
  kind: fileTextKindSchema,
  ocrStatus: fileTextOcrStatusSchema,
  pagesReady: z.number().int().min(0),
  totalPages: z.number().int().positive().nullable(),
});
export type FileTextExtractedPayload = z.infer<typeof fileTextExtractedPayloadSchema>;

/** Событие очистки текста вложений (ADR-0050, #1264) для синхронной чистки `search_chunks` и переиндексации. */
export const fileTextPurgedPayloadSchema = z.object({
  fileIds: z.array(z.uuid()).min(1),
});
export type FileTextPurgedPayload = z.infer<typeof fileTextPurgedPayloadSchema>;

/** Перемещение файлов в единую 30-дневную корзину (#1238). */
export const fileTrashedPayloadSchema = z.object({
  fileIds: z.array(z.uuid()).min(1),
  actorId: z.uuid().nullable(),
  reason: storageDeleteReasonSchema,
});
export type FileTrashedPayload = z.infer<typeof fileTrashedPayloadSchema>;

/** Восстановление файлов из 30-дневной корзины (#1238). */
export const fileRestoredPayloadSchema = z.object({
  fileIds: z.array(z.uuid()).min(1),
  actorId: z.uuid(),
});
export type FileRestoredPayload = z.infer<typeof fileRestoredPayloadSchema>;

/** Физическое удаление файлов из SILO и БД (#1238). */
export const filePurgedPayloadSchema = z.object({
  fileIds: z.array(z.uuid()).min(1),
  actorId: z.uuid().nullable(),
  freedBytes: z.number().int().nonnegative(),
});
export type FilePurgedPayload = z.infer<typeof filePurgedPayloadSchema>;

/** Мягкое уведомление сотрудника об объёме его файлов в хранилище (#1238). */
export const fileStorageNoticePayloadSchema = z.object({
  targetUserId: z.uuid(),
  actorId: z.uuid(),
  usedBytes: z.number().int().nonnegative(),
  directBytes: z.number().int().nonnegative(),
  note: z.string().max(300).optional(),
});
export type FileStorageNoticePayload = z.infer<typeof fileStorageNoticePayloadSchema>;
