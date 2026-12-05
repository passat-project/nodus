import { z } from 'zod';

import { fileTextKindSchema, fileTextOcrStatusSchema } from '../files/file-text.schemas.js';

/**
 * Каталог доменных событий модуля files (I9: каждое событие — в `events`
 * через outbox; префикс = модуль-владелец в ед. числе).
 * - `file.version_created` — версии файлов из сохранений ONLYOFFICE (#138);
 * - `file.text_extracted` — извлечение текста / завершение шага фонового OCR (#1246);
 * - `file.ocr_requested` — постановка файла в фоновый конвейер OCR (#1246, #1250).
 */
export const FILE_EVENTS = {
  VERSION_CREATED: 'file.version_created',
  TEXT_EXTRACTED: 'file.text_extracted',
  OCR_REQUESTED: 'file.ocr_requested',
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
