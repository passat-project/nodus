import { z } from 'zod';
import type { FileTextResponse, FileTextSearchResponse } from '@nodus/contracts';

import { defineTool } from '../tool-definition.js';
import { filesMeta } from './meta/files.meta.js';

/**
 * Инструменты чтения и поиска внутри вложений (#922, #1246):
 * - `files.extract_text` — чтение PDF (включая распознанные сканы OCR), DOCX и изображений;
 * - `files.search_in_file` — полнотекстовый поиск фрагментов внутри 100-страничного файла;
 * - `files.read_pages` — чтение конкретного диапазона страниц без перегрузки контекста.
 *
 * Права проверяет API портала: чужой файл — 404, конфиденциальное письмо — 403.
 */

/** Сколько знаков текста вложения отдаём модели (общий лимит — 16 000). */
const PROJECTION_CHARS = 14_000;
/** Порог уверенности OCR, ниже которого предупреждаем агента о плохом качестве скана. */
const LOW_OCR_CONFIDENCE = 0.6;

/** Форматирует ответ `FileTextResponse` в компактный текстовый блок для модели. */
function projectFileText(data: FileTextResponse, rangeLabel?: string): { text: string } {
  const name = data?.name || 'Вложение';
  const kind = data?.kind === 'docx' ? 'DOCX' : data?.kind === 'image' ? 'Изображение' : 'PDF';
  const totalPages = data?.totalPages ?? null;
  const pages = (data?.pages ?? []).filter(
    (page) => page && typeof page.text === 'string' && typeof page.page === 'number',
  );
  const scanned = (data?.scannedPages ?? []).filter((page) => typeof page === 'number');
  const header = `${name} (${kind}${totalPages ? `, ${totalPages} стр.` : ', без страниц'}${rangeLabel ? `, ${rangeLabel}` : ''})`;
  const textPages = pages.filter((page) => page.text.trim().length > 0);
  if (textPages.length === 0) {
    if (data?.ocrStatus === 'pending' || data?.ocrStatus === 'partial') {
      return {
        text: `${header}: скан сейчас распознаётся в фоне (OCR в очереди). Попробуйте повторить запрос через несколько секунд.`,
      };
    }
    return {
      text: `${header}: текстового слоя нет — это скан или изображения. Содержимое прочитать нельзя.`,
    };
  }
  const parts = [`Файл: ${header}`];
  let budget = PROJECTION_CHARS;
  const lowConfPages: number[] = [];
  for (const page of textPages) {
    if (budget <= 0) break;
    if (
      page.source === 'ocr' &&
      typeof page.confidence === 'number' &&
      page.confidence < LOW_OCR_CONFIDENCE
    ) {
      lowConfPages.push(page.page);
    }
    const text = page.text.length > budget ? page.text.slice(0, budget) : page.text;
    const tag = page.source === 'ocr' ? ' [OCR]' : '';
    parts.push(`— стр. ${page.page}${tag} —`, text);
    budget -= text.length;
  }
  if (data?.truncated === true || budget <= 0) {
    parts.push(
      '[текст сокращён по лимиту — для поиска нужного раздела используй files.search_in_file или files.read_pages]',
    );
  }
  if (lowConfPages.length > 0) {
    parts.push(
      `Внимание: низкое качество скана на стр. ${lowConfPages.join(', ')} (уверенность OCR < 60%) — возможны опечатки в цифрах и мелком шрифте.`,
    );
  }
  if (scanned.length > 0) {
    const note =
      data?.ocrStatus === 'pending' || data?.ocrStatus === 'partial'
        ? 'Страницы ещё распознаются в фоне (OCR)'
        : 'Страницы без текстового слоя (не читаются)';
    parts.push(`${note}: ${scanned.join(', ')}.`);
  }
  return { text: parts.join('\n') };
}

export const filesExtractTextTool = defineTool({
  ...filesMeta['files.extract_text'],
  id: 'files.extract_text',
  title: 'Вложения: прочитать текст',
  description:
    'Прочитать текст PDF (включая OCR сканов), DOCX или изображения по fileId. Отдаёт текст по страницам. Для больших PDF — files.search_in_file и files.read_pages.',
  keywords: [
    'прочитай документ',
    'прочитать вложение',
    'текст файла',
    'что в акте',
    'приложенный акт',
    'скан письма',
    'смета',
    'договор',
    'pdf',
    'docx',
    'extract text',
  ],
  module: 'files',
  kind: 'read',
  featureFlag: 'assistant',
  hot: true,
  input: z.object({ fileId: z.uuid() }),
  api: { method: 'GET', path: '/files/:id/text' },
  build: (input) => ({ path: `/files/${input.fileId}/text` }),
  project: (data: FileTextResponse) => projectFileText(data),
});

export const filesSearchInFileTool = defineTool({
  ...filesMeta['files.search_in_file'],
  id: 'files.search_in_file',
  title: 'Вложения: поиск внутри файла',
  description:
    'Поиск страниц и фрагментов внутри PDF/скана по ключевым словам, шифру или номеру. Возвращает номера страниц и сниппеты.',
  keywords: ['найди в файле', 'поиск в pdf', 'на какой странице', 'шифр в чертеже'],
  module: 'files',
  kind: 'read',
  featureFlag: 'assistant',
  hot: false,
  input: z.object({
    fileId: z.uuid(),
    query: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(25).optional(),
  }),
  api: { method: 'GET', path: '/files/:id/text/search' },
  build: (input) => ({
    path: `/files/${input.fileId}/text/search`,
    query: {
      q: input.query,
      ...(input.limit !== undefined ? { limit: String(input.limit) } : {}),
    },
  }),
  project: (data: FileTextSearchResponse) => {
    const name = data?.name || 'Вложение';
    const hits = data?.hits ?? [];
    if (hits.length === 0) {
      const pendingNote =
        data?.ocrStatus === 'pending' || data?.ocrStatus === 'partial'
          ? ' (часть страниц ещё распознаётся в фоне)'
          : '';
      return {
        text: `В файле ${name} по запросу «${data?.query ?? ''}» совпадений не найдено${pendingNote}.`,
      };
    }
    const lines = [
      `Совпадения в файле ${name}${data?.totalPages ? ` (${data.totalPages} стр.)` : ''} по запросу «${data.query}»:`,
    ];
    for (const hit of hits) {
      const tag = hit.source === 'ocr' ? ' [OCR]' : '';
      lines.push(`- стр. ${hit.page}${tag}: ${hit.snippet}`);
    }
    lines.push('Чтобы прочитать полный текст найденных страниц, вызови files.read_pages.');
    return { text: lines.join('\n') };
  },
});

export const filesReadPagesTool = defineTool({
  ...filesMeta['files.read_pages'],
  id: 'files.read_pages',
  title: 'Вложения: прочитать страницы',
  description:
    'Прочитать диапазон страниц (1–20 стр.) PDF или многостраничного скана (например шапку стр. 1–2 или найденный раздел).',
  keywords: ['прочитай страницы', 'шапка письма', 'диапазон страниц'],
  module: 'files',
  kind: 'read',
  featureFlag: 'assistant',
  hot: false,
  input: z
    .object({
      fileId: z.uuid(),
      fromPage: z.number().int().min(1).max(500),
      toPage: z.number().int().min(1).max(500),
    })
    .refine((v) => v.toPage >= v.fromPage, { message: 'toPage >= fromPage' })
    .refine((v) => v.toPage - v.fromPage + 1 <= 20, { message: 'Не более 20 страниц за вызов' }),
  api: { method: 'GET', path: '/files/:id/text/pages' },
  build: (input) => ({
    path: `/files/${input.fileId}/text/pages`,
    query: { from: String(input.fromPage), to: String(input.toPage) },
  }),
  project: (data: FileTextResponse) => projectFileText(data, 'выбранные страницы'),
});

export const filesTools = [filesExtractTextTool, filesSearchInFileTool, filesReadPagesTool];
