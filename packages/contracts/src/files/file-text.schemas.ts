import { z } from 'zod';

/**
 * Текст вложения для ИИ-агента и поиска (#922, #1246): PDF (текстовый слой +
 * локальный OCR сканов), DOCX и растровые изображения (JPG/PNG/WEBP/BMP/TIFF/HEIC).
 * Права — те же, что у открытия вложения в портале (FileAccessRegistry:
 * владение, участник беседы, видимое письмо); чужие — 404, конфиденциальные — 403.
 *
 * Страницы идут отдельными блоками: ответ обязан ссылаться на файл и
 * страницу. Для объёмных PDF доступны поиск внутри файла (`GET /files/:id/text/search`)
 * и чтение диапазона страниц (`GET /files/:id/text/pages`).
 */

export const fileTextKindSchema = z.enum(['pdf', 'docx', 'image']);
export type FileTextKind = z.infer<typeof fileTextKindSchema>;

export const fileTextPageSourceSchema = z.enum(['native', 'ocr']);
export type FileTextPageSource = z.infer<typeof fileTextPageSourceSchema>;

/** Статусы фонового и синхронного извлечения/OCR текста файла (#1246, #1250). */
export const fileTextOcrStatusSchema = z.enum([
  'none',
  'pending',
  'partial',
  'ready',
  'failed',
  'skipped',
]);
export type FileTextOcrStatus = z.infer<typeof fileTextOcrStatusSchema>;

/** Поддерживаемые расширения растровых изображений для локального OCR (GIF/анимации исключены). */
const OCR_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);

/** Поддерживаемые MIME-типы растровых изображений для локального OCR (без image/gif). */
const OCR_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/x-ms-bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
]);

/**
 * Определяет вид файла для фонового OCR и извлечения текста (`pdf` | `docx` | `image` | `null`).
 * Общая чистая функция-реестр форматов в контрактах (ADR-0021): единое правило
 * для модулей `files`, `chat`, `kb` и `correspondence` без кросс-модульных импортов (I3/I6).
 */
export function detectOcrFileKind(name: string, mime: string): FileTextKind | null {
  const lowerName = name.toLowerCase();
  const lowerMime = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    return 'docx';
  }
  if (OCR_IMAGE_MIMES.has(lowerMime)) return 'image';
  const dot = lowerName.lastIndexOf('.');
  if (dot >= 0 && OCR_IMAGE_EXTENSIONS.has(lowerName.slice(dot))) return 'image';
  return null;
}

export const fileTextPageSchema = z.object({
  /** Номер страницы с 1; у DOCX и одиночных фото — одна запись с номером 1. */
  page: z.number().int().positive(),
  text: z.string(),
  /** Источник текста страницы: нативный текстовый слой или локальный OCR (#1246). */
  source: fileTextPageSourceSchema.optional(),
  /** Средняя уверенность OCR по странице (0..1); null/undefined для нативного текста. */
  confidence: z.number().min(0).max(1).nullable().optional(),
});
export type FileTextPage = z.infer<typeof fileTextPageSchema>;

export const fileTextResponseSchema = z.object({
  fileId: z.uuid(),
  name: z.string().min(1),
  kind: fileTextKindSchema,
  /** Всего страниц; null — формат без страниц (DOCX). */
  totalPages: z.number().int().positive().nullable(),
  /** Сколько страниц реально извлечено (лимит страниц/знаков). */
  pagesRead: z.number().int().nonnegative(),
  pages: z.array(fileTextPageSchema),
  chars: z.number().int().nonnegative(),
  /** Текст обрезан лимитом — честная пометка для ответа. */
  truncated: z.boolean(),
  /** Страницы без распознанного текста (скан в очереди, ошибка OCR или OCR выключен). */
  scannedPages: z.array(z.number().int().positive()),
  /** Статус фонового OCR файла (#1246). */
  ocrStatus: fileTextOcrStatusSchema.optional(),
});
export type FileTextResponse = z.infer<typeof fileTextResponseSchema>;

/** Параметры поиска фрагментов внутри конкретного вложения (`GET /files/:id/text/search`). */
export const fileTextSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});
export type FileTextSearchQuery = z.infer<typeof fileTextSearchQuerySchema>;

/** Один найденный фрагмент на конкретной странице документа. */
export const fileTextSearchHitSchema = z.object({
  page: z.number().int().positive(),
  source: fileTextPageSourceSchema,
  confidence: z.number().min(0).max(1).nullable(),
  snippet: z.string(),
});
export type FileTextSearchHit = z.infer<typeof fileTextSearchHitSchema>;

/** Ответ поиска внутри конкретного файла (`GET /files/:id/text/search`). */
export const fileTextSearchResponseSchema = z.object({
  fileId: z.uuid(),
  name: z.string().min(1),
  query: z.string(),
  totalPages: z.number().int().positive().nullable(),
  ocrStatus: fileTextOcrStatusSchema,
  hits: z.array(fileTextSearchHitSchema),
});
export type FileTextSearchResponse = z.infer<typeof fileTextSearchResponseSchema>;

/** Параметры чтения диапазона страниц (`GET /files/:id/text/pages`). */
export const fileTextPagesQuerySchema = z
  .object({
    from: z.coerce.number().int().min(1).max(500),
    to: z.coerce.number().int().min(1).max(500),
  })
  .refine((value) => value.to >= value.from, {
    message: 'Конечная страница должна быть не меньше начальной',
    path: ['to'],
  })
  .refine((value) => value.to - value.from + 1 <= 20, {
    message: 'За один запрос можно прочитать не более 20 страниц',
    path: ['to'],
  });
export type FileTextPagesQuery = z.infer<typeof fileTextPagesQuerySchema>;
