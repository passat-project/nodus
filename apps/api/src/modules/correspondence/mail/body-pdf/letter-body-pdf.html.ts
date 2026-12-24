import { defaultTreeAdapter, html as parse5Html, parse, serialize } from 'parse5';
import type { DefaultTreeAdapterTypes, Token } from 'parse5';

import { sanitizeCss } from './letter-body-pdf.css.js';
import { createBoundedTreeAdapter, estimateAttrsBytes } from './letter-body-pdf.tree-adapter.js';

/**
 * Безопасная подготовка HTML и plain-text писем для рендера в PDF (Gotenberg/Chromium, #56, #1264).
 * Санитизация выполняется поверх полноценного WHATWG HTML5-парсера `parse5` с флагом
 * `scriptingEnabled: false` (1-в-1 совпадает с `--chromium-disable-javascript=true` в Gotenberg),
 * что исключает рассинхрон парсеров (mXSS), рекомпозицию тегов и обходы через foreign content/RAWTEXT.
 */

/** Ошибка превышения допустимой сложности HTML-дерева письма (защита от AST-амплификации и OOM). */
export class MailHtmlTooComplexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailHtmlTooComplexError';
  }
}

/** Параметры парсера и сериализатора `parse5`: совпадают с режимом Chromium без JS. */
const PARSE5_OPTIONS = { scriptingEnabled: false } as const;

/** Максимальное число посещённых узлов AST за один прогон санитизации (защита от AFE-бомб). */
export const MAX_AST_NODES = 150_000;

/** Максимальный оценённый объём сериализуемого AST в символах/байтах до вызова `serialize()`. */
export const MAX_ESTIMATED_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Максимальная длина значения обычного HTML-атрибута (защита от клонирования AFE). */
export const MAX_ATTR_VALUE_LEN = 4_096;

/** Максимальная длина inline data-URI картинки в `<img src="data:image/...">`. */
export const MAX_DATA_IMAGE_ATTR_LEN = 10 * 1024 * 1024;

/** Опасные теги, вырезаемые целиком вместе со всем поддеревом (вкл. `template.content` и `meta`). */
const STRIP_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'meta',
  'svg',
  'math',
  'portal',
  'template',
  'noframes',
  'noembed',
  'xmp',
  'plaintext',
]);

/** Атрибуты, запрещённые безусловно на любых элементах (вкл. `srcset`/`imagesrcset` — не нужны офлайн-PDF). */
const FORBIDDEN_ATTRS = new Set(['srcdoc', 'formaction', 'ping', 'xmlns', 'srcset', 'imagesrcset']);

/** Навигационные URL-атрибуты: допускают внешние и почтовые ссылки (`http:`, `https:`, `mailto:`, `tel:`, `#...`). */
const NAV_URL_ATTRS = new Set(['href', 'action']);

/** Ресурсные URL-атрибуты: допускают только локальные растровые ассеты `img-N.<ext>` и растровый `data:image/*;base64`. */
const RESOURCE_URL_ATTRS = new Set(['src', 'poster', 'background', 'data', 'xlink:href']);

/** Разрешённые схемы навигационных ссылок (`href`, `action`). */
const SAFE_NAV_SCHEME_RE = /^(?:https?:\/\/|mailto:|tel:)/;

/** Разрешённый локальный растровый ассет, сформированный сервисом из inline `cid:`-вложения. */
const SAFE_LOCAL_ASSET_RE = /^img-\d+\.(?:png|jpe?g|gif|webp|bmp|avif|ico)$/;

/** Безопасный растровый `data:image/*;base64,...` URI (SVG намеренно запрещён). */
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon);base64,[A-Za-z0-9+/= \t\r\n]+$/i;

/** Недопустимые символы в имени элемента (результат сломанных тегов вроде `<if<!--x-->` или `<if<script>`). */
const UNSAFE_TAG_NAME_RE = /[<>"'=\s]/;

/** Печатные CSS-правила: белый лист, чёрный текст и отключение фоновых картинок (вставляется последним в `<head>`). */
const PRINT_STYLE_CSS =
  'body{background:#fff!important;background-image:none!important;color:#000!important}body *{background-color:transparent!important;background-image:none!important}';

/** Счётчик бюджета узлов и оценённого объёма AST при итеративном обходе. */
interface AstBudget {
  nodes: number;
  bytes: number;
}

/** Экранирует спецсимволы HTML для безопасного вывода plain-text писем в `<pre>`. */
const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** Возвращает каноническое имя атрибута в нижнем регистре с учётом XML/XLink-префикса. */
function canonicalAttrName(attr: Token.Attribute): string {
  if (attr.namespace === parse5Html.NS.XLINK) return `xlink:${attr.name.toLowerCase()}`;
  if (attr.namespace === parse5Html.NS.XMLNS) {
    const lower = attr.name.toLowerCase();
    return lower === 'xmlns' ? 'xmlns' : `xmlns:${lower}`;
  }
  return attr.prefix
    ? `${attr.prefix.toLowerCase()}:${attr.name.toLowerCase()}`
    : attr.name.toLowerCase();
}

/** Удаляет управляющие ASCII-символы (0x00–0x20, 0x7F) и приводит URL к нижнему регистру (WHATWG URL). */
function normalizeUrlForSchemeCheck(rawValue: string): string {
  let out = '';
  for (let i = 0; i < rawValue.length; i++) {
    const code = rawValue.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) continue;
    out += rawValue[i]!;
  }
  return out.toLowerCase();
}

/**
 * Проверяет безопасность навигационного URL (`href`, `action`):
 * разрешает только пустую строку, якорь `#...` и схемы `http://`, `https://`, `mailto:`, `tel:`.
 * Блокирует `javascript:`, `vbscript:`, `file:`, `data:`, `blob:`, `filesystem:`, `/` , `\\` и `..`.
 */
function isSafeNavUrl(rawValue: string): boolean {
  const normalized = normalizeUrlForSchemeCheck(rawValue);
  if (normalized.length === 0 || normalized.startsWith('#')) return true;
  return SAFE_NAV_SCHEME_RE.test(normalized);
}

/**
 * Проверяет безопасность ресурсного URL (`src`, `poster`, `background`, `data`, `xlink:href`):
 * разрешает строго локальные растровые ассеты `img-N.<ext>` и растровый `data:image/*;base64,...`.
 * Запрещает `http:`/`https:` (защита от SSRF и tracking pixels), `file:`, SVG и относительные пути.
 */
function isSafeResourceUrl(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) return false;
  return SAFE_LOCAL_ASSET_RE.test(trimmed) || SAFE_DATA_IMAGE_RE.test(trimmed);
}

/** Удаляет управляющие C0/DEL-символы (вкл. 0x1B ESC), оставляя табуляцию и переводы строк. */
function stripControlChars(input: string): string {
  let out = '';
  let chunkStart = 0;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const isUnsafeControl =
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    if (isUnsafeControl) {
      if (i > chunkStart) out += input.slice(chunkStart, i);
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return input;
  return chunkStart < input.length ? out + input.slice(chunkStart) : out;
}

/** Учитывает узлы и байты в бюджете AST и мгновенно прерывает обход при превышении лимитов. */
function chargeAstBudget(budget: AstBudget, addedNodes: number, addedBytes: number): void {
  budget.nodes += addedNodes;
  budget.bytes += addedBytes;
  if (budget.nodes > MAX_AST_NODES) {
    throw new MailHtmlTooComplexError(
      `HTML письма превысил допустимое число узлов AST (${MAX_AST_NODES})`,
    );
  }
  if (budget.bytes > MAX_ESTIMATED_OUTPUT_BYTES) {
    throw new MailHtmlTooComplexError(
      `HTML письма превысил допустимый объём AST (${MAX_ESTIMATED_OUTPUT_BYTES} байт)`,
    );
  }
}

/**
 * Фильтрует атрибуты элемента на месте: удаляет обработчики `on*`, запрещённые атрибуты,
 * слишком длинные значения (защита от AFE-клонирования), опасные URL и санитизирует `style="..."`.
 */
function sanitizeElementAttrs(element: DefaultTreeAdapterTypes.Element, tag: string): void {
  if (element.attrs.length === 0) return;
  const kept: Token.Attribute[] = [];
  for (const rawAttr of element.attrs) {
    const attr =
      rawAttr.value.length > 0 ? { ...rawAttr, value: stripControlChars(rawAttr.value) } : rawAttr;
    const name = canonicalAttrName(attr);
    if (name.startsWith('on') || FORBIDDEN_ATTRS.has(name) || name.startsWith('xmlns:')) {
      continue;
    }
    const isImgDataUri =
      tag === 'img' &&
      name === 'src' &&
      attr.value.trimStart().toLowerCase().startsWith('data:image/');
    const maxLen = isImgDataUri ? MAX_DATA_IMAGE_ATTR_LEN : MAX_ATTR_VALUE_LEN;
    if (attr.value.length > maxLen) {
      continue;
    }
    if (NAV_URL_ATTRS.has(name) && !isSafeNavUrl(attr.value)) {
      continue;
    }
    if (RESOURCE_URL_ATTRS.has(name) && !isSafeResourceUrl(attr.value)) {
      continue;
    }
    if (name === 'style') {
      const cleanedStyle = sanitizeCss(attr.value, 'inline');
      if (cleanedStyle.length === 0) continue;
      kept.push({ ...attr, value: cleanedStyle });
      continue;
    }
    kept.push(attr);
  }
  element.attrs = kept;
}

/** Проверяет, является ли узел элементом AST `parse5`. */
function isElementNode(
  node: DefaultTreeAdapterTypes.Node,
): node is DefaultTreeAdapterTypes.Element {
  return defaultTreeAdapter.isElementNode(node);
}

/** Собирает сырой текст всех дочерних текстовых узлов (для содержимого `<style>`). */
function extractTextContent(element: DefaultTreeAdapterTypes.Element): string {
  let text = '';
  for (const child of element.childNodes) {
    if (defaultTreeAdapter.isTextNode(child)) {
      text += child.value;
    }
  }
  return text;
}

/**
 * Итеративно (без глубокой рекурсии — защита от stack overflow) очищает AST документа `parse5`:
 * контролирует бюджет узлов/байт ДО `serialize()`, удаляет комментарии, опасные теги с поддеревом,
 * `<meta http-equiv>`, санитизирует CSS в `<style>` и `style="..."`, разворачивает сломанные
 * теги с `<>"'=` в имени и фильтрует атрибуты оставшихся элементов.
 */
function sanitizeDocumentAst(doc: DefaultTreeAdapterTypes.Document): void {
  const budget: AstBudget = { nodes: 0, bytes: 0 };
  const stack: DefaultTreeAdapterTypes.ParentNode[] = [doc];
  while (stack.length > 0) {
    const parent = stack.pop()!;
    const pending: DefaultTreeAdapterTypes.ChildNode[] = [];
    for (let i = parent.childNodes.length - 1; i >= 0; i--) {
      pending.push(parent.childNodes[i]!);
    }
    const kept: DefaultTreeAdapterTypes.ChildNode[] = [];

    while (pending.length > 0) {
      const child = pending.pop()!;
      chargeAstBudget(budget, 1, 0);
      if (defaultTreeAdapter.isCommentNode(child)) {
        continue;
      }
      if (isElementNode(child)) {
        const tag = child.tagName.toLowerCase();
        if (STRIP_TAGS.has(tag)) {
          // У `<template>` сбрасываем также отдельный DocumentFragment `content`.
          if ('content' in child && child.content) {
            child.content.childNodes = [];
          }
          continue;
        }
        if (UNSAFE_TAG_NAME_RE.test(tag)) {
          // Сломанный тег вроде `<if<!--x-->` или `<if<script>`: разворачиваем детей в родителя за O(N).
          for (let i = child.childNodes.length - 1; i >= 0; i--) {
            pending.push(child.childNodes[i]!);
          }
          continue;
        }
        if (tag === 'style') {
          const rawCss = extractTextContent(child);
          if (budget.bytes + rawCss.length > MAX_ESTIMATED_OUTPUT_BYTES) {
            throw new MailHtmlTooComplexError(
              `HTML письма превысил допустимый объём AST (${MAX_ESTIMATED_OUTPUT_BYTES} байт)`,
            );
          }
          const cleanedCss = sanitizeCss(rawCss, 'block');
          if (cleanedCss.length === 0) continue;
          sanitizeElementAttrs(child, tag);
          child.parentNode = parent;
          child.childNodes = [];
          defaultTreeAdapter.insertText(child, cleanedCss);
          chargeAstBudget(
            budget,
            0,
            tag.length * 2 + 5 + estimateAttrsBytes(child.attrs) + cleanedCss.length,
          );
          kept.push(child);
          continue;
        }
        sanitizeElementAttrs(child, tag);
        chargeAstBudget(budget, 0, tag.length * 2 + 5 + estimateAttrsBytes(child.attrs));
        child.parentNode = parent;
        kept.push(child);
        if (child.childNodes.length > 0) {
          stack.push(child);
        }
        continue;
      }
      if (defaultTreeAdapter.isTextNode(child)) {
        child.value = stripControlChars(child.value);
        chargeAstBudget(budget, 0, child.value.length);
      }
      child.parentNode = parent;
      kept.push(child);
    }

    parent.childNodes = kept;
  }
}

/** Находит узел `<head>` в разобранном `parse5`-документе (создаёт при нестандартной структуре). */
function ensureHeadElement(doc: DefaultTreeAdapterTypes.Document): DefaultTreeAdapterTypes.Element {
  let htmlEl = doc.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      isElementNode(node) && node.tagName.toLowerCase() === 'html',
  );
  if (!htmlEl) {
    htmlEl = defaultTreeAdapter.createElement('html', parse5Html.NS.HTML, []);
    defaultTreeAdapter.appendChild(doc, htmlEl);
  }
  let headEl = htmlEl.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      isElementNode(node) && node.tagName.toLowerCase() === 'head',
  );
  if (!headEl) {
    headEl = defaultTreeAdapter.createElement('head', parse5Html.NS.HTML, []);
    const firstChild = htmlEl.childNodes[0];
    if (firstChild) defaultTreeAdapter.insertBefore(htmlEl, headEl, firstChild);
    else defaultTreeAdapter.appendChild(htmlEl, headEl);
  }
  return headEl;
}

/** Вставляет `<meta charset="utf-8">` первым дочерним узлом `<head>` для единой кодировки. */
function injectUtf8Meta(doc: DefaultTreeAdapterTypes.Document): void {
  const headEl = ensureHeadElement(doc);
  const metaEl = defaultTreeAdapter.createElement('meta', parse5Html.NS.HTML, [
    { name: 'charset', value: 'utf-8' },
  ]);
  const firstChild = headEl.childNodes[0];
  if (firstChild) defaultTreeAdapter.insertBefore(headEl, metaEl, firstChild);
  else defaultTreeAdapter.appendChild(headEl, metaEl);
}

/** Вставляет печатный `<style>` последним дочерним узлом в `<head>`, чтобы стили письма его не перебивали. */
function injectPrintStyle(doc: DefaultTreeAdapterTypes.Document): void {
  const headEl = ensureHeadElement(doc);
  const styleEl = defaultTreeAdapter.createElement('style', parse5Html.NS.HTML, []);
  defaultTreeAdapter.insertText(styleEl, PRINT_STYLE_CSS);
  defaultTreeAdapter.appendChild(headEl, styleEl);
}

/** Разбирает HTML через WHATWG-парсер `parse5` без JS с ограниченным `treeAdapter` и выполняет полную AST-санитизацию. */
function parseAndSanitizeDocument(rawHtml: string): DefaultTreeAdapterTypes.Document {
  const treeAdapter = createBoundedTreeAdapter({
    maxNodes: MAX_AST_NODES,
    maxBytes: MAX_ESTIMATED_OUTPUT_BYTES,
    onExceed: (message) => {
      throw new MailHtmlTooComplexError(message);
    },
  });
  const doc = parse(rawHtml, { ...PARSE5_OPTIONS, treeAdapter });
  sanitizeDocumentAst(doc);
  injectUtf8Meta(doc);
  return doc;
}

/**
 * Санитизация HTML-письма перед рендером в Chromium (defense-in-depth, #1264):
 * разбирает документ через WHATWG HTML5-парсер `parse5` (`scriptingEnabled: false`),
 * ограничивает сложность AST (`MailHtmlTooComplexError`), удаляет комментарии, опасные теги
 * (вкл. `xmp`, `plaintext`, все `<meta>`), управляющие C0/DEL-символы, обработчики `on*`,
 * `srcset`/`imagesrcset`, опасные CSS-конструкции и небезопасные URL-схемы; фиксирует UTF-8.
 */
export function sanitizeMailHtmlForPdf(html: string): string {
  if (html.length === 0) return '';
  return serialize(parseAndSanitizeDocument(html), PARSE5_OPTIONS);
}

/**
 * Печатный вид HTML-письма: белый лист, чёрный текст, отключённые фоновые изображения —
 * тёмные письма остаются читаемыми в копии (санитизация через `parse5`, фиксация `<meta charset="utf-8">`
 * первым узлом `<head>` и вставка `<style>` последним ребёнком `<head>` AST).
 */
export function printHtml(rawHtml: string): string {
  const doc = parseAndSanitizeDocument(rawHtml);
  injectPrintStyle(doc);
  return serialize(doc, PARSE5_OPTIONS);
}

/** Текст письма — читательской колонкой (как вкладка «Текст письма»). */
export function plainHtml(text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 serif;margin:0}</style></head><body><pre>${escapeHtml(stripControlChars(text))}</pre></body></html>`;
}
