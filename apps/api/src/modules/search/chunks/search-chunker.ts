import { createHash } from 'node:crypto';
import {
  extractPlainTextFromMarkdown,
  splitMarkdownIntoSections,
  type SearchSourceType,
} from '@nodus/contracts';

import type { FileTextReadyFile } from '../../../core/ports/file-text-reader.port.js';
import type { SearchSourceRow } from '../../../core/ports/search-source.port.js';
import {
  CHUNK_OVERLAP_CHARS,
  CHUNK_SINGLE_MAX_CHARS,
  CHUNK_TARGET_CHARS,
  normalizeChunkText,
  safeSlice,
  splitTextRecursively,
} from './search-chunker-text.js';

export {
  CHUNK_OVERLAP_CHARS,
  CHUNK_SINGLE_MAX_CHARS,
  CHUNK_TARGET_CHARS,
  safeSlice,
  splitTextRecursively,
};

/**
 * Единый детерминированный Parent–Child чанкер для таблицы `search_chunks` (#1251, #1269, ADR-0062).
 *
 * Правила нарезки:
 * - Конфиденциальные сущности (`confidential === true`, ADR-0050) → всегда `[]`;
 * - Статьи БЗ (`kb_page`): `splitMarkdownIntoSections`, глава ≤ 850 → 1 чанк,
 *   длиннее → рекурсивная нарезка до ~750 знаков с overlap 150, шапка `[БЗ · ...]`,
 *   сохранение `headingSlug` и `headingPath`;
 * - Вложения PDF/DOCX (`file_text_pages`): якорь = страница; ≤ 850 → 1 чанк,
 *   длиннее → рекурсивно до ~750 с overlap 150, шапка `[<родитель> · Имя · стр. N/M]`;
 * - Скриншоты (`kind === 'image'`): шапка `[Скриншот · Имя · <родитель>]`;
 * - Сообщения чата (`message`): текст векторизуется через треды и временные эпизоды в
 *   `chat-episode-chunker.ts` (#1269); здесь для `message` нарезаются только вложения (`fileId`);
 * - Задачи, проекты, письма, сотрудники: ≤ 850 → 1 чанк, длиннее → рекурсивно с overlap 150.
 */

/** Максимальная длина контекстной шапки чанка (защита от переполнения контекста модели, #1264). */
const MAX_CONTEXT_PREFIX_CHARS = 160;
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
  /** Упорядоченный список ID сообщений чата в чанке эпизода/треда (#1269); пусто для остальных источников. */
  clusterMessageIds?: readonly string[];
  /** ID беседы для чанков `sourceType === 'message'` (прямая очистка без `JOIN search_documents`, #1269). */
  conversationId?: string | null;
  /** ID корня треда для текстовых чанков тредов (`null` для основной ленты и прочих источников, #1269). */
  threadRootId?: string | null;
  /** `true` строго у 0-го чанка треда с вклеенной выдержкой корня (`rootSnippet`, #1269). */
  hasRootContext?: boolean;
}

/** Нормализует шапку и тело чанка и собирает единую входную строку для эмбеддинга. */
function formatChunkText(
  rawPrefix: string,
  rawContent: string,
): { contextPrefix: string; content: string; embeddingInput: string } {
  const trimmed = rawPrefix.trim();
  const contextPrefix =
    trimmed.length > MAX_CONTEXT_PREFIX_CHARS
      ? `${safeSlice(trimmed, MAX_CONTEXT_PREFIX_CHARS - 1).trimEnd()}]`
      : trimmed;
  const content = normalizeChunkText(rawContent);
  return {
    contextPrefix,
    content,
    embeddingInput: contextPrefix ? `${contextPrefix}\n${content}` : content,
  };
}

/** Вычисляет детерминированный SHA-256 чанка (согласованно с `makePreparedSearchChunk`). */
export function computeChunkSha256(contextPrefix: string, content: string): string {
  const { embeddingInput } = formatChunkText(contextPrefix, content);
  return createHash('sha256').update(embeddingInput, 'utf8').digest('hex');
}

/** Собирает объект `PreparedSearchChunk` с предвычисленным `embeddingInput` и `contentSha256`. */
export function makePreparedSearchChunk(params: {
  sourceType: SearchSourceType;
  sourceId: string;
  fileId: string | null;
  chunkIndex: number;
  page: number | null;
  headingSlug: string | null;
  headingPath: string | null;
  contextPrefix: string;
  content: string;
  clusterMessageIds?: readonly string[];
  conversationId?: string | null;
  threadRootId?: string | null;
  hasRootContext?: boolean;
}): PreparedSearchChunk {
  const { contextPrefix, content, embeddingInput } = formatChunkText(
    params.contextPrefix,
    params.content,
  );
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
  return clean.length > max ? `${safeSlice(clean, max - 1).trimEnd()}…` : clean;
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
    case 'project_node': {
      const code = typeof payload['code'] === 'string' ? payload['code'].trim() : '';
      const prefix = code ? `Папка ${code}` : 'Папка';
      raw = title ? `${prefix} · ${title}` : prefix;
      break;
    }
    case 'message':
      return 'Чат';
    case 'employee':
      raw = title ? `Сотрудник · ${title}` : 'Сотрудник';
      break;
    case 'file':
      raw = title ? `Файл · ${title}` : 'Файл';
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
        makePreparedSearchChunk({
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

/** Нарезает основной текст обычной сущности (задача, проект, письмо, сотрудник, имя файла). */
function chunkStandardEntity(
  doc: SearchSourceRow,
  parentLabel: string,
  hasAttachmentPages = false,
): PreparedSearchChunk[] {
  // Текст сообщений чата векторизуется эпизодами и тредами в `chat-episode-chunker.ts` (#1269).
  if (doc.type === 'message') return [];
  // Для сущности `file` при наличии постраничного текста вложений (`attachments`) не дублируем
  // выдержку `body` — оставляем 1 короткий чанк по имени/токенам файла (#1833).
  if (doc.type === 'file' && hasAttachmentPages) {
    const fileTitle = normalizeChunkText(doc.title);
    if (fileTitle.length < MIN_MEANINGFUL_CHUNK_CHARS) return [];
    return [
      makePreparedSearchChunk({
        sourceType: doc.type,
        sourceId: doc.id,
        fileId: null,
        chunkIndex: 0,
        page: null,
        headingSlug: null,
        headingPath: null,
        contextPrefix: `[${parentLabel}]`,
        content: fileTitle,
      }),
    ];
  }
  const primaryBody = (doc.chunkPrimaryText ?? doc.body).trim();
  const title = doc.title.trim();
  const rawText = normalizeChunkText(
    title && primaryBody && !primaryBody.startsWith(title)
      ? `${title}\n${primaryBody}`
      : primaryBody || title,
  );
  if (rawText.length < MIN_MEANINGFUL_CHUNK_CHARS) return [];

  const contextPrefix = `[${parentLabel}]`;
  const pieces = splitTextRecursively(rawText);
  return pieces.map((piece, idx) =>
    makePreparedSearchChunk({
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
          makePreparedSearchChunk({
            sourceType: doc.type,
            sourceId: doc.id,
            fileId: file.fileId,
            chunkIndex: idx++,
            page: page.page,
            headingSlug: null,
            headingPath: null,
            contextPrefix,
            content: piece,
            ...(doc.type === 'message' && doc.conversationId
              ? { conversationId: doc.conversationId }
              : {}),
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
      : chunkStandardEntity(doc, parentLabel, attachments.length > 0);

  const attachmentChunks =
    attachments.length > 0 ? chunkAttachments(doc, parentLabel, attachments) : [];

  const all = [...entityChunks, ...attachmentChunks];
  return all.length > MAX_CHUNKS_PER_SOURCE ? all.slice(0, MAX_CHUNKS_PER_SOURCE) : all;
}
