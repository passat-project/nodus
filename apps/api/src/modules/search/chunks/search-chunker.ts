import { createHash } from 'node:crypto';
import {
  extractPlainTextFromMarkdown,
  splitMarkdownIntoSections,
  type SearchSourceType,
} from '@nodus/contracts';

import type { FileTextReadyFile } from '../../../core/ports/file-text-reader.port.js';
import type { SearchSourceRow } from '../../../core/ports/search-source.port.js';

/**
 * Единый детерминированный Parent–Child чанкер для таблицы `search_chunks` (#1251, ADR-0062).
 *
 * Правила нарезки:
 * - Конфиденциальные сущности (`confidential === true`, ADR-0050) → всегда `[]`;
 * - Статьи БЗ (`kb_page`): `splitMarkdownIntoSections`, глава ≤ 1 000 → 1 чанк,
 *   длиннее → рекурсивная нарезка до ~900 знаков с overlap 150, шапка `[БЗ · ...]`,
 *   сохранение `headingSlug` и `headingPath`;
 * - Вложения PDF/DOCX (`file_text_pages`): якорь = страница; ≤ 1 000 → 1 чанк,
 *   длиннее → рекурсивно до ~900 с overlap 150, шапка `[<родитель> · Имя · стр. N/M]`;
 * - Скриншоты (`kind === 'image'`): шапка `[Скриншот · Имя · <родитель>]`;
 * - Сообщения чата (`message`): короткие реплики `< 25` знаков не векторизуются
 *   (остаются в FTS), приложенные PDF/скриншоты векторизуются отдельно по `fileId`;
 * - Задачи, проекты, письма, сотрудники: ≤ 1 000 → 1 чанк, длиннее → рекурсивно с overlap 150.
 */

/** Порог, до которого глава/страница/описание не дробится (с запасом под `--ubatch-size 2048` × батч 2, #1264). */
export const CHUNK_SINGLE_MAX_CHARS = 1_000;
/** Целевой размер дочернего чанка при дроблении длинных страниц/глав. */
export const CHUNK_TARGET_CHARS = 900;
/** Максимальная длина контекстной шапки чанка (защита от переполнения контекста модели, #1264). */
const MAX_CONTEXT_PREFIX_CHARS = 160;
/** Перекрытие соседних дочерних чанков (1–2 строки) для сохранения связности контекста. */
export const CHUNK_OVERLAP_CHARS = 150;
/** Минимальная длина текста сообщения чата для векторизации («ок», «+» остаются только в FTS). */
export const CHAT_MIN_VECTOR_CHARS = 25;
/** Минимальная длина непустого чанка после нормализации. */
const MIN_MEANINGFUL_CHUNK_CHARS = 8;
/** Защитный потолок числа чанков на один источник (предотвращает OOM и долгие транзакции). */
export const MAX_CHUNKS_PER_SOURCE = 400;

/** Детерминированный текстовый чанк, готовый к вычислению эмбеддинга и записи в `search_chunks`. */
export interface PreparedSearchChunk {
  sourceType: SearchSourceType;
  sourceId: string;
  fileId: string | null;
  chunkIndex: number;
  page: number | null;
  headingSlug: string | null;
  headingPath: string | null;
  contextPrefix: string;
  content: string;
  /** Полный текст, подаваемый в `EmbeddingProvider.embedDocuments` (шапка + текст). */
  embeddingInput: string;
  /** SHA-256 от `embeddingInput` (инкрементальная дедупликация пересчёта). */
  contentSha256: string;
}

/** Линейно удаляет хвостовые пробелы и табуляции у каждой строки (защита от ReDoS в V8). */
function stripTrailingHorizontalSpaces(input: string): string {
  const lines = input.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let end = line.length;
    while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end--;
    if (end !== line.length) lines[i] = line.slice(0, end);
  }
  return lines.join('\n');
}

/** Нормализует переводы строк и сжимает избыточные пустые строки, сохраняя абзацы. */
function normalizeChunkText(raw: string): string {
  return stripTrailingHorizontalSpaces(raw.replace(/\r\n?/g, '\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Рекурсивно режет длинный текст на окна ≤ `targetChars` с перекрытием `overlapChars`.
 * Границы выбираются мягко: сначала абзацы (`\n\n`), затем строки (`\n`), предложения
 * (`. ` / `! ` / `? `), слова (` `), и только в крайнем случае — жёсткий срез.
 */
export function splitTextRecursively(
  rawText: string,
  maxSingleChars = CHUNK_SINGLE_MAX_CHARS,
  targetChars = CHUNK_TARGET_CHARS,
  overlapChars = CHUNK_OVERLAP_CHARS,
): string[] {
  const text = normalizeChunkText(rawText);
  if (!text) return [];
  if (text.length <= maxSingleChars) return [text];

  const safeTarget = Math.max(100, targetChars);
  const safeOverlap = Math.max(0, Math.min(overlapChars, Math.floor(safeTarget / 3)));
  const result: string[] = [];
  let start = 0;

  while (start < text.length) {
    const remaining = text.length - start;
    if (remaining <= maxSingleChars) {
      const tail = text.slice(start).trim();
      if (tail.length > 0) result.push(tail);
      break;
    }

    const hardEnd = Math.min(text.length, start + safeTarget);
    const minCut = start + Math.floor(safeTarget * 0.45);
    const cut = findNaturalBoundary(text, minCut, hardEnd);
    const piece = text.slice(start, cut).trim();
    if (piece.length > 0) result.push(piece);

    // Сдвигаемся вперёд с перекрытием `safeOverlap`, гарантируя строгий прогресс.
    const nextStart = Math.max(start + 1, cut - safeOverlap);
    start = advanceToWordStart(text, nextStart, cut);
  }

  return result;
}

/** Ищет лучшую границу разреза текста в диапазоне `[minPos, maxPos]`. */
function findNaturalBoundary(text: string, minPos: number, maxPos: number): number {
  const window = text.slice(minPos, maxPos);
  const separators = ['\n\n', '\n', '. ', '! ', '? ', '; ', ' '];
  for (const sep of separators) {
    const idx = window.lastIndexOf(sep);
    if (idx > 0) {
      return minPos + idx + sep.length;
    }
  }
  return maxPos;
}

/** Выравнивает начало перекрывающегося окна на начало слова, чтобы не рвать слово посередине. */
function advanceToWordStart(text: string, pos: number, fallback: number): number {
  if (pos <= 0 || pos >= text.length) return pos;
  if (/\s/.test(text[pos - 1]!)) {
    let i = pos;
    while (i < fallback && /\s/.test(text[i]!)) i++;
    return i < fallback ? i : pos;
  }
  const spaceAfter = text.indexOf(' ', pos);
  if (spaceAfter > pos && spaceAfter < fallback) {
    return spaceAfter + 1;
  }
  return pos;
}

/** Вычисляет детерминированный SHA-256 чанка для инкрементального пересчёта. */
export function computeChunkSha256(contextPrefix: string, content: string): string {
  const input = contextPrefix ? `${contextPrefix}\n${content}` : content;
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Собирает объект `PreparedSearchChunk` с предвычисленным `embeddingInput` и `contentSha256`. */
function makeChunk(params: {
  sourceType: SearchSourceType;
  sourceId: string;
  fileId: string | null;
  chunkIndex: number;
  page: number | null;
  headingSlug: string | null;
  headingPath: string | null;
  contextPrefix: string;
  content: string;
}): PreparedSearchChunk {
  const trimmedPrefix = params.contextPrefix.trim();
  const contextPrefix =
    trimmedPrefix.length > MAX_CONTEXT_PREFIX_CHARS
      ? `${trimmedPrefix.slice(0, MAX_CONTEXT_PREFIX_CHARS - 1).trimEnd()}]`
      : trimmedPrefix;
  const content = normalizeChunkText(params.content);
  const embeddingInput = contextPrefix ? `${contextPrefix}\n${content}` : content;
  return {
    ...params,
    contextPrefix,
    content,
    embeddingInput,
    contentSha256: createHash('sha256').update(embeddingInput, 'utf8').digest('hex'),
  };
}

/** Максимальная длина сегмента родительской шапки, чтобы имя файла и `стр. N/M` не срезались (#1264). */
const MAX_PARENT_LABEL_CHARS = 84;
/** Максимальная длина имени файла в шапке чанка вложения. */
const MAX_FILE_NAME_IN_PREFIX = 50;

/** Обрезает строку до `max` символов с многоточием без разрыва контекстных суффиксов. */
function clipLabel(value: string, max: number): string {
  const clean = value.trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** Формирует лаконичную человекочитаемую шапку родительской сущности для контекста чанка. */
function buildParentLabel(doc: SearchSourceRow): string {
  const payload = doc.payload ?? {};
  const title = doc.title.trim();
  let raw: string;
  switch (doc.type) {
    case 'kb_page': {
      const pathLabel = typeof payload['pathLabel'] === 'string' ? payload['pathLabel'].trim() : '';
      raw = !pathLabel
        ? title
          ? `БЗ · ${title}`
          : 'БЗ'
        : !title || pathLabel.endsWith(title)
          ? `БЗ · ${pathLabel}`
          : `БЗ · ${pathLabel} → ${title}`;
      break;
    }
    case 'letter': {
      const reg = typeof payload['regNumber'] === 'string' ? payload['regNumber'].trim() : '';
      const base = reg ? `Письмо №${reg}` : 'Письмо';
      raw = title ? `${base} · ${title}` : base;
      break;
    }
    case 'task': {
      const num = payload['number'];
      const prefix =
        typeof num === 'number' || typeof num === 'string' ? `Задача ПП-${num}` : 'Задача';
      raw = title ? `${prefix} · ${title}` : prefix;
      break;
    }
    case 'project': {
      const code = typeof payload['code'] === 'string' ? payload['code'].trim() : '';
      const prefix = code ? `Проект ${code}` : 'Проект';
      raw = title ? `${prefix} · ${title}` : prefix;
      break;
    }
    case 'message':
      return 'Чат';
    case 'employee':
      raw = title ? `Сотрудник · ${title}` : 'Сотрудник';
      break;
  }
  return clipLabel(raw, MAX_PARENT_LABEL_CHARS);
}

/** Нарезает Markdown-статью БЗ по главам (`splitMarkdownIntoSections`), сохраняя `headingSlug`. */
function chunkKbMarkdown(doc: SearchSourceRow, parentLabel: string): PreparedSearchChunk[] {
  const markdown = (doc.chunkMarkdown ?? doc.body ?? '').trim();
  if (!markdown) return [];
  const sections = splitMarkdownIntoSections(markdown);
  const chunks: PreparedSearchChunk[] = [];
  let idx = 0;

  for (const section of sections) {
    const plain = extractPlainTextFromMarkdown(section.bodyMarkdown).trim();
    const sectionText =
      section.title && plain ? `${section.title}\n${plain}` : plain || section.title;
    if (sectionText.trim().length < MIN_MEANINGFUL_CHUNK_CHARS) continue;

    const headingPath = section.breadcrumbs.length > 0 ? section.breadcrumbs.join(' → ') : null;
    const contextPrefix = headingPath ? `[${parentLabel} → ${headingPath}]` : `[${parentLabel}]`;

    for (const piece of splitTextRecursively(sectionText)) {
      if (piece.length < MIN_MEANINGFUL_CHUNK_CHARS) continue;
      chunks.push(
        makeChunk({
          sourceType: doc.type,
          sourceId: doc.id,
          fileId: null,
          chunkIndex: idx++,
          page: null,
          headingSlug: section.id,
          headingPath,
          contextPrefix,
          content: piece,
        }),
      );
    }
  }
  return chunks;
}

/** Нарезает основной текст обычной сущности (задача, проект, письмо, чат, сотрудник). */
function chunkStandardEntity(doc: SearchSourceRow, parentLabel: string): PreparedSearchChunk[] {
  const primaryBody = (doc.chunkPrimaryText ?? doc.body).trim();
  let rawText: string;
  if (doc.type === 'message') {
    rawText = normalizeChunkText(primaryBody);
    // Короткие реплики < 25 знаков («ок», «+», «спасибо») не векторизуются — остаются в FTS.
    if (rawText.length < CHAT_MIN_VECTOR_CHARS) return [];
  } else {
    const title = doc.title.trim();
    rawText = normalizeChunkText(
      title && primaryBody && !primaryBody.startsWith(title)
        ? `${title}\n${primaryBody}`
        : primaryBody || title,
    );
    if (rawText.length < MIN_MEANINGFUL_CHUNK_CHARS) return [];
  }

  const contextPrefix = `[${parentLabel}]`;
  const pieces = splitTextRecursively(rawText);
  return pieces.map((piece, idx) =>
    makeChunk({
      sourceType: doc.type,
      sourceId: doc.id,
      fileId: null,
      chunkIndex: idx,
      page: null,
      headingSlug: null,
      headingPath: null,
      contextPrefix,
      content: piece,
    }),
  );
}

/** Нарезает вложения документа (`file_text_pages`) с якорем страницы и отдельной нумерацией по `fileId`. */
function chunkAttachments(
  doc: SearchSourceRow,
  parentLabel: string,
  attachments: readonly FileTextReadyFile[],
): PreparedSearchChunk[] {
  const chunks: PreparedSearchChunk[] = [];
  for (const file of attachments) {
    let idx = 0;
    const isImage = file.kind === 'image';
    for (const page of file.pages) {
      const normalized = normalizeChunkText(page.text);
      if (normalized.length < MIN_MEANINGFUL_CHUNK_CHARS) continue;

      const safeFileName = clipLabel(file.fileName, MAX_FILE_NAME_IN_PREFIX);
      const pageSuffix =
        file.totalPages && file.totalPages > 0
          ? `стр. ${page.page}/${file.totalPages}`
          : `стр. ${page.page}`;
      const contextPrefix = isImage
        ? `[Скриншот · ${safeFileName} · ${parentLabel}]`
        : `[${parentLabel} · ${safeFileName} · ${pageSuffix}]`;

      for (const piece of splitTextRecursively(normalized)) {
        if (piece.length < MIN_MEANINGFUL_CHUNK_CHARS) continue;
        chunks.push(
          makeChunk({
            sourceType: doc.type,
            sourceId: doc.id,
            fileId: file.fileId,
            chunkIndex: idx++,
            page: page.page,
            headingSlug: null,
            headingPath: null,
            contextPrefix,
            content: piece,
          }),
        );
      }
    }
  }
  return chunks;
}

/**
 * Строит полный детерминированный набор чанков для одного поискового документа и его вложений.
 * Для конфиденциальных сущностей (ADR-0050) всегда возвращает пустой массив `[]`.
 */
export function buildDocumentChunks(
  doc: SearchSourceRow,
  attachments: readonly FileTextReadyFile[] = [],
): PreparedSearchChunk[] {
  // Жёсткий инвариант приватности (ADR-0050): конфиденциальные письма/задачи не векторизуются.
  if (doc.confidential) return [];

  const parentLabel = buildParentLabel(doc);
  const entityChunks =
    doc.type === 'kb_page'
      ? chunkKbMarkdown(doc, parentLabel)
      : chunkStandardEntity(doc, parentLabel);

  const attachmentChunks =
    attachments.length > 0 ? chunkAttachments(doc, parentLabel, attachments) : [];

  const all = [...entityChunks, ...attachmentChunks];
  return all.length > MAX_CHUNKS_PER_SOURCE ? all.slice(0, MAX_CHUNKS_PER_SOURCE) : all;
}
