/**
 * Единый умный конвейер вставки (`Ctrl+V` / `Ctrl+Shift+V`) для всех rich-text редакторов
 * Nodus (#2005, #2042):
 * 1. Принудительная чистая вставка (`Ctrl+Shift+V`) — всегда чистый текст без плашки.
 * 2. Родной контент Nodus (`data-pm-slice` или `data-nodus-rich="1"`) — 100% форматирования
 *    сразу (жирный, курсив, подчёркивание, цвета, маркеры, ссылки, таблицы, списки) без плашки.
 * 3. Внешний HTML со списками (`<ul>`/`<ol>` без метки Nodus) — разворачивает списки в строки
 *    с сохранением исходной нумерации (`10.`, `11.`) и всего инлайн-форматирования + плашка.
 * 4. Внешний HTML без списков, но с форматированием — очищает чужие шрифты/фоны (вкл. Google Docs),
 *    сохраняет смысловое форматирование + компактная плашка «Только текст».
 * 5. Сырой Markdown (`text/plain` без `text/html`) — вставляется обычным текстом (сметы `10.` и
 *    `- 150 мм` в полной безопасности); при явной парной разметке предлагает применить в 1 клик.
 */
import type { Content, Editor } from '@tiptap/react';

import { isNodusClipboardHtml } from './rich-text-clipboard.js';
import { plainTextToPasteContent } from './rich-text-list-commands.js';
import {
  analyzeExternalHtml,
  cleanClipboardPlainText,
  normalizeExternalListHtml,
} from './rich-text-paste-normalize.js';
import { insertParsedHtml } from './rich-text-paste-slice.js';

/** Признак HTML-списка (`<ol>`/`<ul>`) и HTML-таблицы (`<table>`). */
const HTML_LIST_TAG_RE = /<(?:ol|ul)[\s>]/iu;
const HTML_TABLE_TAG_RE = /<table[\s>]/iu;
/** Верхний лимит размера внешнего HTML (защита главного потока браузера от многомегабайтного Word-HTML). */
export const MAX_EXTERNAL_HTML_CHARS = 256_000;

/** Верхние границы безопасности при распознавании сырого Markdown. */
const MAX_MARKDOWN_PASTE_CHARS = 32_000;
const DEEP_QUOTE_RE = /^(?:[ \t]*>){13,}/mu;

/** Явная парная разметка Markdown (не срабатывает на сметы `10. 1257-ССР` и `- 150 мм`). */
const EXPLICIT_BOLD_RE =
  /(?:^|[\s([{"'«])(\*\*[^\s*](?:[^*\n]{0,300}?[^\s*])?\*\*)(?=$|[\s.,!?:;)\]}"'»])/u;
const EXPLICIT_UNDERLINE_RE =
  /(?:^|[\s([{"'«])(\+\+[^\s+](?:[^+\n]{0,300}?[^\s+])?\+\+)(?=$|[\s.,!?:;)\]}"'»])/u;
const EXPLICIT_STRIKE_RE =
  /(?:^|[\s([{"'«])(~~[^\s~](?:[^~\n]{0,300}?[^\s~])?~~)(?=$|[\s.,!?:;)\]}"'»])/u;
const EXPLICIT_HIGHLIGHT_RE =
  /(?:^|[\s([{"'«])(==[^\s=](?:[^=\n]{0,300}?[^\s=])?==)(?=$|[\s.,!?:;)\]}"'»])/u;
const EXPLICIT_NODUS_TAG_RE = /\{(?:c|bg):[a-z]+\}[^\n]{1,300}\{\/(?:c|bg)\}/u;
const EXPLICIT_MD_LINK_RE = /\[[^\]\n]{1,200}\]\(https?:\/\/[^\s)]+\)/u;
const EXPLICIT_FENCE_RE = /(?:^|\n)```[^\n]*\n[\s\S]+?\n```(?:\n|$)/u;

/** Вариант переключения режима только что вставленного фрагмента. */
export interface PasteOffer {
  /** Монотонный идентификатор вставки для сброса таймера и ключей React. */
  id: number;
  /** Тип предложения: развёрнутый внешний список | внешнее форматирование | сырой Markdown. */
  kind: 'external-list' | 'external-rich' | 'raw-markdown';
  /** Начальная позиция вставленного фрагмента в документе ProseMirror. */
  from: number;
  /** Конечная позиция вставленного фрагмента в документе ProseMirror. */
  to: number;
  /** Исходный `text/plain` буфера для отката в чистый текст или парсинга Markdown. */
  plain: string;
  /** Очищенный исходный HTML со списками (только для `external-list` — кнопка «Оставить списком»). */
  originalListHtml?: string;
}

/** Доступные действия на компактной плашке после вставки. */
export type PasteOfferAction = 'plain' | 'keep-list' | 'apply-markdown';

let nextPasteOfferId = 1;

/** Определяет, что в буфере обмена внешний HTML-список (Word/браузер), а не Nodus и не таблица. */
export function isExternalHtmlListPaste(html: string, plain: string): boolean {
  if (!html || !plain || !plain.trim()) return false;
  if (isNodusClipboardHtml(html) || HTML_TABLE_TAG_RE.test(html)) return false;
  return HTML_LIST_TAG_RE.test(html);
}

/** Проверяет, содержит ли внешний HTML (не из Nodus) реальное смысловое форматирование
 *  в теле документа (игнорируя `<head><style>` Word и ложные `<b style="font-weight:normal">` Docs). */
export function hasExternalRichFormatting(html: string): boolean {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) return false;
  return analyzeExternalHtml(html).hasFormatting;
}

/** Проверяет, содержит ли чистый текст явную Markdown-разметку (игнорируя сметы `10.` / `- `). */
export function hasExplicitMarkdownFormatting(plain: string): boolean {
  if (!plain || plain.length > MAX_MARKDOWN_PASTE_CHARS) return false;
  if (DEEP_QUOTE_RE.test(plain)) return false;
  return (
    EXPLICIT_BOLD_RE.test(plain) ||
    EXPLICIT_UNDERLINE_RE.test(plain) ||
    EXPLICIT_STRIKE_RE.test(plain) ||
    EXPLICIT_HIGHLIGHT_RE.test(plain) ||
    EXPLICIT_NODUS_TAG_RE.test(plain) ||
    EXPLICIT_MD_LINK_RE.test(plain) ||
    EXPLICIT_FENCE_RE.test(plain)
  );
}

/** Вставляет контент в редактор и возвращает точные границы `[from, to]` вставленного диапазона. */
function insertAndMeasure(editor: Editor, content: Content): { from: number; to: number } | null {
  const from = editor.state.selection.from;
  const ok = editor.chain().focus().insertContent(content).run();
  if (!ok) return null;
  const to = editor.state.selection.to;
  return to > from ? { from, to } : null;
}

/** Опции умного обработчика вставки для редактора Tiptap. */
export interface SmartRichPasteOptions {
  /** Флаг принудительной вставки без форматирования (`Ctrl+Shift+V`). */
  plainOnly?: boolean;
  /** Колбэк показа компактной плашки переключения режима вставки. */
  onOffer?: (offer: PasteOffer) => void;
}

/**
 * Единый обработчик вставки (`Ctrl+V` / `Ctrl+Shift+V`) для редакторов Nodus (#2042).
 * Возвращает `true`, если вставка перехвачена и выполнена; `false` — отдать штатному Tiptap.
 */
export function handleSmartRichPaste(
  editor: Editor | null | undefined,
  event: Pick<ClipboardEvent, 'preventDefault'>,
  plain: string,
  html: string,
  options: SmartRichPasteOptions = {},
): boolean {
  if (!editor) return false;
  const { plainOnly = false, onOffer } = options;

  const cleanPlain = cleanClipboardPlainText(plain);

  if (plainOnly) {
    if (!cleanPlain) return false;
    event.preventDefault();
    editor.chain().focus().insertContent(plainTextToPasteContent(cleanPlain)).run();
    return true;
  }

  if (html && isNodusClipboardHtml(html)) return false;

  // Сверхкрупный внешний HTML (многостраничный Word/ведомость): сразу откатываемся на чистый текст
  // без запуска `DOMParser` (защита главного потока браузера).
  if (html && html.length > MAX_EXTERNAL_HTML_CHARS) {
    if (!cleanPlain) return false;
    event.preventDefault();
    editor.chain().focus().insertContent(plainTextToPasteContent(cleanPlain)).run();
    return true;
  }

  // Внешние HTML-таблицы (Word / Excel / Google Sheets / браузер): очищаем от `<head><style>`,
  // `<o:p>&nbsp;</o:p>`, `javascript:` и `<script>`, затем вставляем распарсенным `Slice` (#2080).
  if (html && HTML_TABLE_TAG_RE.test(html)) {
    event.preventDefault();
    const { sanitized, plainFallback } = analyzeExternalHtml(html);
    if (sanitized) {
      insertParsedHtml(editor, sanitized);
    } else {
      const effectivePlain = cleanPlain || plainFallback;
      if (effectivePlain) {
        editor.chain().focus().insertContent(plainTextToPasteContent(effectivePlain)).run();
      }
    }
    return true;
  }

  if (html && HTML_LIST_TAG_RE.test(html)) {
    event.preventDefault();
    const { flattened, originalListHtml } = normalizeExternalListHtml(html);
    const range = flattened
      ? insertParsedHtml(editor, flattened)
      : cleanPlain
        ? insertAndMeasure(editor, plainTextToPasteContent(cleanPlain))
        : null;
    if (range && onOffer && (originalListHtml || cleanPlain)) {
      onOffer({
        id: nextPasteOfferId++,
        kind: 'external-list',
        from: range.from,
        to: range.to,
        plain: cleanPlain,
        ...(originalListHtml ? { originalListHtml } : {}),
      });
    }
    return true;
  }

  // Любой внешний `text/html` (Word, Google Docs, ONLYOFFICE, почта, браузер) всегда проходит
  // через наш чистильщик и вставляется распарсенным `Slice` (#2080):
  // - если в очищенном теле осталось реальное форматирование — вставляем его + плашка «Только текст»;
  // - если форматирования нет (обычный текст из Word с `<head><style>` / `<span>`) — вставляем
  //   чисто, без пустых обёрток и без лишней плашки.
  if (html) {
    event.preventDefault();
    const { sanitized, hasFormatting, plainFallback } = analyzeExternalHtml(html);
    const effectivePlain = cleanPlain || plainFallback;
    if (hasFormatting && sanitized) {
      const range = insertParsedHtml(editor, sanitized);
      if (range && onOffer && effectivePlain) {
        onOffer({
          id: nextPasteOfferId++,
          kind: 'external-rich',
          from: range.from,
          to: range.to,
          plain: effectivePlain,
        });
      }
      return true;
    }
    if (sanitized) {
      insertParsedHtml(editor, sanitized);
    } else if (effectivePlain) {
      editor.chain().focus().insertContent(plainTextToPasteContent(effectivePlain)).run();
    }
    return true;
  }

  if (!html && cleanPlain && hasExplicitMarkdownFormatting(cleanPlain)) {
    event.preventDefault();
    const range = insertAndMeasure(editor, plainTextToPasteContent(cleanPlain));
    if (range && onOffer) {
      onOffer({
        id: nextPasteOfferId++,
        kind: 'raw-markdown',
        from: range.from,
        to: range.to,
        plain: cleanPlain,
      });
    }
    return true;
  }

  return false;
}
