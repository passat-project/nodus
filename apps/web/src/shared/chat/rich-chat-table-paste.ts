import { MESSAGE_TEXT_MAX_LENGTH } from '@nodus/contracts';
import type { Content, Editor } from '@tiptap/react';

import { isNodusClipboardHtml } from '../rich-text/rich-text-clipboard.js';
import { handleSmartRichPaste } from '../rich-text/rich-text-paste-bridge.js';
import type { SmartRichPasteOptions } from '../rich-text/rich-text-paste.js';
import { buildEntityLinkPasteContent } from './rich-chat-entity-paste.js';

/**
 * Умная вставка таблиц (`Ctrl+V`) в композер чата:
 * - GFM Markdown-таблицы (включая смешанный ответ ИИ-агента «текст → таблица → текст»);
 * - TSV-таблицы (данные с разделителем `\t`, если нет `text/html` с `<table>`).
 * HTML-таблицы из браузера/Excel/Google Таблиц разбирает сам Tiptap (`@tiptap/extension-table`).
 */

/** Строка-разделитель GFM-таблицы (`| --- | :---: |` или `--- | ---`). */
const GFM_SEP_PIPED_RE = /^\|(?:\s*:?-{1,}:?\s*\|)+\s*$/u;
const GFM_SEP_UNPIPED_RE = /^\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\s*$/u;

/** Открывающий/закрывающий забор блока кода (```` ``` ```` или `~~~`). */
const CODE_FENCE_RE = /^\s*(?:`{3,}|~{3,})/u;

/** Признак HTML-таблицы в буфере обмена. */
const HTML_TABLE_RE = /<table[\s>]/iu;

/** Верхние границы автопарсинга таблиц при `Ctrl+V` (защита главного потока браузера от подвисаний). */
const MAX_TSV_COLUMNS = 40;
const MAX_TSV_ROWS = 200;
const MAX_TABLE_PASTE_CHARS = MESSAGE_TEXT_MAX_LENGTH * 2;

/** Проверяет, является ли строка корректным разделителем заголовка GFM-таблицы. */
function isGfmSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return GFM_SEP_PIPED_RE.test(trimmed) || GFM_SEP_UNPIPED_RE.test(trimmed);
}

/** Проверяет, может ли строка быть заголовком GFM-таблицы (содержит `|`, не разделитель). */
function isPotentialHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && !isGfmSeparatorLine(trimmed);
}

/**
 * Определяет, содержит ли текст хотя бы одну GFM Markdown-таблицу вне блоков кода.
 * Линейный проход O(N), без откатов регулярных выражений.
 */
export function containsMarkdownTable(text: string): boolean {
  if (!text || !text.includes('|') || !text.includes('-')) return false;
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  let inCodeFence = false;

  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i]!;
    if (CODE_FENCE_RE.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const next = lines[i + 1]!;
    if (isPotentialHeaderLine(line) && isGfmSeparatorLine(next)) {
      return true;
    }
  }
  return false;
}

/** Экранирует вертикальную черту внутри ячейки GFM-таблицы. */
function escapeTableCell(cell: string): string {
  return cell.trim().replaceAll('\\', '\\\\').replaceAll('|', '\\|');
}

/**
 * Преобразует TSV-фрагмент (строки, разделённые табуляцией) в GFM Markdown-таблицу.
 * Возвращает `null`, если текст не похож на табличные данные (меньше 2 строк или колонок).
 */
export function convertTsvToMarkdownTable(text: string): string | null {
  if (!text || text.length > MAX_TABLE_PASTE_CHARS || !text.includes('\t')) return null;
  const rawLines = text.replace(/\r\n?/gu, '\n').split('\n');
  // Снимаем хвостовые пустые строки (Excel/терминалы часто добавляют `\n` в конце).
  while (rawLines.length > 0 && rawLines[rawLines.length - 1]!.trim() === '') {
    rawLines.pop();
  }
  const nonEmpty = rawLines.filter((line) => line.trim() !== '');
  if (nonEmpty.length < 2 || nonEmpty.length > MAX_TSV_ROWS) return null;

  const tabbedCount = nonEmpty.filter((line) => line.includes('\t')).length;
  if (tabbedCount < 2 || tabbedCount / nonEmpty.length < 0.8) return null;

  const rows = nonEmpty.map((line) => line.split('\t').slice(0, MAX_TSV_COLUMNS));
  const headerCols = rows[0]!.length;
  if (headerCols < 2) return null;

  const colCount = Math.min(MAX_TSV_COLUMNS, Math.max(...rows.map((row) => row.length)));
  const formatRow = (row: string[]): string => {
    const padded: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      padded.push(escapeTableCell(row[c] ?? ''));
    }
    return `| ${padded.join(' | ')} |`;
  };

  const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  return [formatRow(rows[0]!), separator, ...rows.slice(1).map(formatRow)].join('\n');
}

/** Верхняя граница размера HTML-таблицы перед передачей в Tiptap DOMParser. */
const MAX_HTML_TABLE_CHARS = MESSAGE_TEXT_MAX_LENGTH * 8;
const HTML_TR_RE = /<tr[\s>]/giu;
/** Отсечка строк с > 12 ведущими `>` подряд (защита `marked` от DoS/переполнения стека). */
const DEEP_QUOTE_RE = /^(?:[ \t]*>){13,}/mu;

/** Проверяет, безопасен ли размер HTML-таблицы для синхронного разбора ProseMirror. */
export function isOversizedHtmlTable(html: string): boolean {
  if (!html || !HTML_TABLE_RE.test(html)) return false;
  if (html.length > MAX_HTML_TABLE_CHARS) return true;
  let trCount = 0;
  HTML_TR_RE.lastIndex = 0;
  while (HTML_TR_RE.exec(html) !== null) {
    trCount += 1;
    if (trCount > MAX_TSV_ROWS) return true;
  }
  return false;
}

/**
 * Решает, нужно ли перехватить вставку для распознавания таблицы из `text/plain`.
 * - Если в `text/html` уже есть `<table>`, возвращает `null` (его разберёт сам Tiptap).
 * - Если `text/plain` содержит Markdown-таблицу — возвращает исходный Markdown (при безопасной вложенности `>`).
 * - Если `text/plain` похож на TSV — возвращает сконвертированную Markdown-таблицу.
 */
export function resolveTablePasteMarkdown(plain: string, html: string): string | null {
  if (html && HTML_TABLE_RE.test(html)) return null;
  if (!plain || plain.length > MAX_TABLE_PASTE_CHARS) return null;
  if (DEEP_QUOTE_RE.test(plain)) return null;
  if (containsMarkdownTable(plain)) return plain;
  return convertTsvToMarkdownTable(plain);
}

/** Итеративно проверяет, содержит ли дерево JSONContent (результат `editor.markdown.parse`) узел `table`. */
export function hasTableNode(root: unknown): boolean {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const candidate = node as { type?: unknown; content?: unknown };
    if (candidate.type === 'table') return true;
    if (Array.isArray(candidate.content)) {
      for (const child of candidate.content) stack.push(child);
    }
  }
  return false;
}

/** Проверяет, находится ли курсор внутри ячейки таблицы (`tableCell` / `tableHeader`) или указанного узла. */
export function hasSelectionAncestor(
  $from: { depth: number; node: (depth: number) => { type: { name: string } } },
  names: readonly string[],
): boolean {
  for (let d = $from.depth; d > 0; d -= 1) {
    if (names.includes($from.node(d).type.name)) return true;
  }
  return false;
}

/** Безопасно обрезает строку по длине UTF-16 без разрыва суррогатной пары на конце (#1702). */
function safeSliceUtf16(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  let end = maxLen;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return value.slice(0, end);
}

/** Минимальный контракт редактора для безопасной вставки таблиц из буфера обмена. */
interface TablePasteEditorLike {
  markdown?: { parse: (md: string) => { content?: Content[] } };
  chain: () => {
    focus: () => {
      insertContent: (content: Content) => { run: () => boolean };
    };
  };
}

/**
 * Обрабатывает вставку таблиц (`Ctrl+V`): отсекает сверхкрупные HTML-таблицы,
 * разбирает GFM Markdown / TSV через `editor.markdown.parse` с `try/catch`.
 * Возвращает `true`, если событие обработано и вставка выполнена.
 */
export function tryHandleTablePaste(
  editor: TablePasteEditorLike | null,
  event: { preventDefault: () => void },
  plain: string,
  html: string,
): boolean {
  if (!editor) return false;
  if (isOversizedHtmlTable(html)) {
    event.preventDefault();
    const safePlain = safeSliceUtf16(plain, MESSAGE_TEXT_MAX_LENGTH);
    if (safePlain) editor.chain().focus().insertContent({ type: 'text', text: safePlain }).run();
    return true;
  }
  const tableMarkdown = resolveTablePasteMarkdown(plain, html);
  if (!tableMarkdown || !editor.markdown) return false;
  try {
    const parsed = editor.markdown.parse(tableMarkdown);
    if (hasTableNode(parsed) && Array.isArray(parsed.content) && parsed.content.length > 0) {
      event.preventDefault();
      editor.chain().focus().insertContent(parsed.content).run();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Единый конвейер вставки (`Ctrl+V` / `Ctrl+Shift+V`) для `RichChatField` (#1395, #2005, #2042):
 * файлы → чистая вставка `Ctrl+Shift+V` → таблицы (GFM/TSV/oversized HTML) →
 * чипы сущностей (для ссылок без родного rich-HTML) → умная вставка (свой Nodus 100%,
 * внешние списки разворачиваются без потери инлайн-стилей, сырой Markdown по плашке).
 */
export function handleRichChatPaste(
  editor: Editor | null,
  event: ClipboardEvent,
  onPasteFiles?: (files: File[]) => void,
  pasteOptions: SmartRichPasteOptions = {},
): boolean {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (files.length > 0) {
    event.preventDefault();
    onPasteFiles?.(files);
    return true;
  }
  const plain = event.clipboardData?.getData('text/plain') ?? '';
  const html = event.clipboardData?.getData('text/html') ?? '';
  if (pasteOptions.plainOnly) {
    return handleSmartRichPaste(editor, event, plain, html, pasteOptions);
  }
  if (tryHandleTablePaste(editor, event, plain, html)) return true;
  if (!isNodusClipboardHtml(html)) {
    const pasteNodes = buildEntityLinkPasteContent(plain);
    if (pasteNodes && editor) {
      event.preventDefault();
      editor.chain().focus().insertContent(pasteNodes).run();
      return true;
    }
  }
  return handleSmartRichPaste(editor, event, plain, html, pasteOptions);
}
