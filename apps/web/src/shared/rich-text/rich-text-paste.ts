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

/** Контракт лениво подгружаемого нормализатора внешнего HTML (`rich-text-paste-normalize.ts`). */
export interface ExternalHtmlNormalizer {
  normalizeExternalListHtml: (html: string) => {
    flattened: string | null;
    originalListHtml: string | null;
  };
  sanitizeExternalHtml: (html: string) => string | null;
}

let cachedNormalizer: ExternalHtmlNormalizer | null = null;
let normalizerPromise: Promise<ExternalHtmlNormalizer> | null = null;

/** Регистрирует синхронный нормализатор внешнего HTML (используется после прогрева и в тестах). */
export function registerPasteNormalizer(normalizer: ExternalHtmlNormalizer): void {
  cachedNormalizer = normalizer;
}

/** Лениво прогревает нормализатор внешнего HTML вне стартового чанка; при ошибке сбрасывает
 *  кэш промиса, чтобы сетевой сбой или деплой не «отравили» вставку до F5 (#2042). */
export function preloadPasteNormalizer(): Promise<ExternalHtmlNormalizer> {
  if (cachedNormalizer) return Promise.resolve(cachedNormalizer);
  if (!normalizerPromise) {
    normalizerPromise = import('./rich-text-paste-normalize.js')
      .then((mod) => {
        cachedNormalizer = {
          normalizeExternalListHtml: mod.normalizeExternalListHtml,
          sanitizeExternalHtml: mod.sanitizeExternalHtml,
        };
        return cachedNormalizer;
      })
      .catch((err) => {
        normalizerPromise = null;
        throw err;
      });
  }
  return normalizerPromise;
}

/** Признак HTML-списка (`<ol>`/`<ul>`) и HTML-таблицы (`<table>`). */
const HTML_LIST_TAG_RE = /<(?:ol|ul)[\s>]/iu;
const HTML_TABLE_TAG_RE = /<table[\s>]/iu;
/** Верхний лимит размера внешнего HTML (защита главного потока браузера от многомегабайтного Word-HTML). */
export const MAX_EXTERNAL_HTML_CHARS = 256_000;
/** Линейные (без ReDoS) детекторы смысловых тегов и inline-стилей во внешнем HTML. */
const EXTERNAL_RICH_TAG_RE =
  /<(?:strong|b|em|i|u|s|del|code|pre|blockquote|mark|h[1-6]|a\s[^<>]{0,2048}href=)/iu;
const EXTERNAL_RICH_STYLE_RE =
  /(?:font-weight\s*:\s*(?:bold|[6-9]00)|font-style\s*:\s*italic|text-decoration(?:-line)?\s*:[^;":]{0,120}(?:underline|line-through))/iu;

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

/** Проверяет, содержит ли внешний HTML (не из Nodus) реальные признаки форматирования. */
export function hasExternalRichFormatting(html: string): boolean {
  if (!html || html.length > MAX_EXTERNAL_HTML_CHARS) return false;
  return EXTERNAL_RICH_TAG_RE.test(html) || EXTERNAL_RICH_STYLE_RE.test(html);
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

  if (plainOnly) {
    if (!plain) return false;
    event.preventDefault();
    editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
    return true;
  }

  if (html && isNodusClipboardHtml(html)) return false;
  if (html && HTML_TABLE_TAG_RE.test(html)) return false;

  // Сверхкрупный внешний HTML (многостраничный Word/ведомость): сразу откатываемся на чистый текст
  // без запуска регекспов и синхронного `DOMParser` (защита главного потока браузера).
  if (html && html.length > MAX_EXTERNAL_HTML_CHARS) {
    if (!plain) return false;
    event.preventDefault();
    editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
    return true;
  }

  const expectedDoc = editor.state.doc;

  /** Безопасный откат на plain-текст при сетевом отказе загрузки ленивого чанка нормализатора. */
  const fallbackInsertPlain = () => {
    if (editor.isDestroyed || editor.state.doc !== expectedDoc || !plain) return;
    editor.chain().focus().insertContent(plainTextToPasteContent(plain)).run();
  };

  if (html && HTML_LIST_TAG_RE.test(html)) {
    event.preventDefault();
    const applyExternalList = (norm: ExternalHtmlNormalizer, checkDoc: boolean) => {
      if (editor.isDestroyed || (checkDoc && editor.state.doc !== expectedDoc)) return;
      const { flattened, originalListHtml } = norm.normalizeExternalListHtml(html);
      const range = flattened
        ? insertAndMeasure(editor, flattened)
        : plain
          ? insertAndMeasure(editor, plainTextToPasteContent(plain))
          : null;
      if (range && onOffer && (originalListHtml || plain)) {
        onOffer({
          id: nextPasteOfferId++,
          kind: 'external-list',
          from: range.from,
          to: range.to,
          plain,
          ...(originalListHtml ? { originalListHtml } : {}),
        });
      }
    };
    if (cachedNormalizer) applyExternalList(cachedNormalizer, false);
    else void preloadPasteNormalizer().then((n) => applyExternalList(n, true), fallbackInsertPlain);
    return true;
  }

  if (html && hasExternalRichFormatting(html)) {
    event.preventDefault();
    const applyExternalRich = (norm: ExternalHtmlNormalizer, checkDoc: boolean) => {
      if (editor.isDestroyed || (checkDoc && editor.state.doc !== expectedDoc)) return;
      const sanitized = norm.sanitizeExternalHtml(html);
      const range = sanitized
        ? insertAndMeasure(editor, sanitized)
        : plain
          ? insertAndMeasure(editor, plainTextToPasteContent(plain))
          : null;
      if (range && onOffer && plain && sanitized) {
        onOffer({
          id: nextPasteOfferId++,
          kind: 'external-rich',
          from: range.from,
          to: range.to,
          plain,
        });
      }
    };
    if (cachedNormalizer) applyExternalRich(cachedNormalizer, false);
    else void preloadPasteNormalizer().then((n) => applyExternalRich(n, true), fallbackInsertPlain);
    return true;
  }

  if (!html && plain && hasExplicitMarkdownFormatting(plain)) {
    event.preventDefault();
    const range = insertAndMeasure(editor, plainTextToPasteContent(plain));
    if (range && onOffer) {
      onOffer({
        id: nextPasteOfferId++,
        kind: 'raw-markdown',
        from: range.from,
        to: range.to,
        plain,
      });
    }
    return true;
  }

  return false;
}
