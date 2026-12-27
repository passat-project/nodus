import { stripRichTextExtensions } from '../rich-text/rich-text-strip-ext.js';

/**
 * Однопроходное декодирование базовых и числовых HTML-сущностей и очистка
 * inline-разметки для заголовков Markdown БЗ (#1917).
 * Вынесено из `markdown-sections.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Именованные HTML-сущности, встречающиеся в заголовках Markdown (Map исключает обращение к прототипу вроде `&constructor;`). */
const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

/** Однопроходно декодирует базовые и числовые HTML-сущности без двойного раскрытия. */
export function decodeKbHtmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]+));/giu,
    (raw, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (named) {
        return NAMED_HTML_ENTITIES.get(named.toLowerCase()) ?? raw;
      }
      const codePoint = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
      // Отбрасываем управляющие коды и суррогатные пары, чтобы не порождать битый Unicode.
      if (
        !Number.isFinite(codePoint) ||
        codePoint < 0x20 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        return raw;
      }
      return String.fromCodePoint(codePoint);
    },
  );
}

/** Очищает строку заголовка от `{c:...}`, CommonMark-экранирования, inline-маркеров и HTML-сущностей. */
export function cleanKbHeadingInlineText(
  text: string,
  stripLinks: (line: string) => string,
): string {
  const withoutLinks = stripLinks(stripRichTextExtensions(text));
  const unescaped = withoutLinks.replace(
    /\\([\\`*_{}[\]()#+\-.!&<>~|])|([`*_~])/gu,
    (_match, escaped: string | undefined) => escaped ?? '',
  );
  return decodeKbHtmlEntities(unescaped).replace(/\s+/gu, ' ').trim();
}
