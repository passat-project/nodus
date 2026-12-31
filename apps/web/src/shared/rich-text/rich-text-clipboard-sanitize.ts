/**
 * Строгий allowlist-санитайзер HTML буфера обмена Nodus (#1699, #2042, #2080):
 * - отсекает опасные теги (`script`, `style`, `head`, `svg`, `img`, формы и т.д.) и небезопасные URL;
 * - удаляет пустые `<o:p>&nbsp;</o:p>` Microsoft Office и разворачивает пустые оболочки
 *   (`<span>` без `data-rt-color`, `<a>` без валидного `href`, пустые/пробельные инлайн-теги);
 * - защищён жёсткими потолками глубины (`MAX_CLIPBOARD_DOM_DEPTH`) и числа узлов (`MAX_CLIPBOARD_DOM_NODES`).
 */
import { isRichTextColor } from '@nodus/contracts';

/** Разрешённые теги в `text/html` буфера обмена (совпадают с RichTextView и Tiptap). */
const SAFE_CLIPBOARD_TAGS = new Set(
  'P BR STRONG B EM I U S DEL CODE PRE BLOCKQUOTE UL OL LI H1 H2 H3 H4 H5 H6 A SPAN MARK HR TABLE THEAD TBODY TR TH TD'.split(
    ' ',
  ),
);

/** Теги, содержимое которых целиком отбрасывается при санитайзе HTML буфера. */
const DROPPED_CLIPBOARD_TAGS = new Set(
  'SCRIPT STYLE HEAD TITLE META LINK NOSCRIPT TEMPLATE XML SVG IMG BUTTON INPUT TEXTAREA SELECT IFRAME OBJECT EMBED'.split(
    ' ',
  ),
);

/** Теги форматирования и списков, которые бессмысленны без видимого содержимого (#2080). */
const EMPTY_DROP_TAGS = new Set('STRONG B EM I U S DEL CODE MARK A SPAN UL OL LI'.split(' '));

/** Строгий белый список допустимых URL-схем для `<a href>` в буфере обмена. */
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\]|%5c|%2f)|\?cards=|#)/i;
/** Пределы обхода DOM при санитайзе HTML (защита от переполнения стека и зависания на больших документах). */
const MAX_CLIPBOARD_DOM_DEPTH = 48;
const MAX_CLIPBOARD_DOM_NODES = 20_000;

/** Проверяет наличие управляющих ASCII-символов (в т. ч. `\t`, `\n`, `\r`), которые WHATWG URL вырезает. */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Единая проверка безопасности `href` для буфера обмена и Markdown-вставки (отсекает
 *  управляющие ASCII-символы, `javascript:`, `file:///`, protocol-relative и `/%5c`/`/%2f`). */
export function isSafeClipboardHref(raw: string): boolean {
  const trimmed = raw.trim();
  return Boolean(trimmed) && !hasControlChars(trimmed) && SAFE_HREF_RE.test(trimmed);
}

/** Рекурсивно очищает клонированное поддерево DOM для безопасной записи в `text/html`
 *  с потолком глубины и числа узлов (защита от DoS/переполнения стека на внешнем HTML). */
function cleanNodeForClipboard(
  node: Node,
  targetDoc: Document,
  depth: number,
  budget: { remaining: number },
): Node | null {
  if (budget.remaining <= 0) return null;
  budget.remaining -= 1;

  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  if (depth > MAX_CLIPBOARD_DOM_DEPTH) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }

  const el = node as Element;
  const tag = el.tagName.toUpperCase();
  if (tag === 'BUTTON' && el.getAttribute('data-slot') === 'mention-chip') {
    return targetDoc.createTextNode(el.textContent ?? '');
  }
  if (DROPPED_CLIPBOARD_TAGS.has(tag)) return null;
  // Служебные пустые маркеры Microsoft Office (`<o:p>&nbsp;</o:p>`) отбрасываем целиком,
  // чтобы они не создавали лишние неразрывные пробелы и пустые абзацы.
  if (tag === 'O:P' && (el.textContent ?? '').replace(/\u00A0/g, '').trim() === '') {
    return null;
  }

  /** Разворачивает элемент-обёртку в очищенный `DocumentFragment` его детей (без пустых оболочек). */
  const unwrapChildren = (): DocumentFragment => {
    const fragment = targetDoc.createDocumentFragment();
    for (const child of el.childNodes) {
      if (budget.remaining <= 0) break;
      const cleaned = cleanNodeForClipboard(child, targetDoc, depth + 1, budget);
      if (cleaned) fragment.appendChild(cleaned);
    }
    return fragment;
  };

  if (!SAFE_CLIPBOARD_TAGS.has(tag)) {
    return unwrapChildren();
  }

  // Пустые `<span>` (без нашего семантического `data-rt-color`) и `<a>` без безопасного `href`
  // (вкл. Word-якоря `<a name="_Toc...">` и `javascript:` ссылки) разворачиваем в детей,
  // чтобы не оставлять пустых оболочек `<span>...</span>` / `<a>...</a>` (#2080).
  if (tag === 'SPAN') {
    const color = el.getAttribute('data-rt-color');
    if (!color || !isRichTextColor(color)) {
      return unwrapChildren();
    }
  }
  if (tag === 'A') {
    const href = el.getAttribute('href')?.trim() ?? '';
    if (!isSafeClipboardHref(href)) {
      return unwrapChildren();
    }
  }

  const out = targetDoc.createElement(tag.toLowerCase());
  if (tag === 'A') {
    const href = el.getAttribute('href')?.trim() ?? '';
    out.setAttribute('href', href);
  } else if (tag === 'SPAN') {
    const color = el.getAttribute('data-rt-color');
    if (color && isRichTextColor(color)) {
      out.setAttribute('data-rt-color', color);
    }
  } else if (tag === 'MARK') {
    const bg = el.getAttribute('data-rt-bg');
    if (bg && isRichTextColor(bg)) {
      out.setAttribute('data-rt-bg', bg);
    }
  } else if (tag === 'U' && el.hasAttribute('data-rt-u')) {
    out.setAttribute('data-rt-u', '');
  } else if (tag === 'OL') {
    const startRaw = el.getAttribute('start')?.trim() ?? '';
    if (/^\d{1,6}$/.test(startRaw) && startRaw !== '1') {
      out.setAttribute('start', startRaw);
    }
  } else if (tag === 'TD' || tag === 'TH') {
    for (const spanAttr of ['colspan', 'rowspan'] as const) {
      const raw = el.getAttribute(spanAttr)?.trim() ?? '';
      const num = Number.parseInt(raw, 10);
      if (/^\d{1,2}$/.test(raw) && num >= 2 && num <= 20) {
        out.setAttribute(spanAttr, String(num));
      }
    }
  }

  for (const child of el.childNodes) {
    if (budget.remaining <= 0) break;
    const cleaned = cleanNodeForClipboard(child, targetDoc, depth + 1, budget);
    if (cleaned) out.appendChild(cleaned);
  }

  // Отбрасываем пустые оболочки (`<b></b>`, `<strong></strong>`, `<a href="..."></a>`, `<ul><li></li></ul>`),
  // а пробельные инлайн-теги (`<b> </b>`) разворачиваем в обычный текст, чтобы не склеивать соседние слова
  // и не вызывать ложное срабатывание плашки на мусоре Office/Docs (#2080).
  if (EMPTY_DROP_TAGS.has(tag) && !out.querySelector('br')) {
    const text = out.textContent ?? '';
    if (text.length === 0) return null;
    if (text.trim().length === 0) {
      return tag === 'UL' || tag === 'OL' || tag === 'LI' ? null : targetDoc.createTextNode(text);
    }
  }

  return out;
}

/** Возвращает безопасный HTML из узла или DocumentFragment (либо null, если разметки нет). */
export function sanitizeClipboardHtml(source: Node): string | null {
  const wrapper = document.createElement('div');
  const budget = { remaining: MAX_CLIPBOARD_DOM_NODES };
  if (source.nodeType === Node.ELEMENT_NODE || source.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    for (const child of source.childNodes) {
      if (budget.remaining <= 0) break;
      const cleaned = cleanNodeForClipboard(child, document, 0, budget);
      if (cleaned) wrapper.appendChild(cleaned);
    }
  } else {
    return null;
  }
  const html = wrapper.innerHTML.trim();
  return html.length > 0 ? html : null;
}
