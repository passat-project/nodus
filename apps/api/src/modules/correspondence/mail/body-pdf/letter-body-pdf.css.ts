/**
 * Fail-closed санитайзер CSS для `<style>` и `style="..."` HTML-писем перед рендером в PDF (#1264).
 * Нейтрализует обходы через C0-символы, CSS-комментарии и backslash-экранирование (вкл. вложенные),
 * вырезает внешние/локальные загрузки (`@import`, `@font-face`, `url()`, `image-set()`, `src()`),
 * перехват макета (`@page`) и опасные свойства (`filter`, `behavior`, `-moz-binding`),
 * сохраняя обычное текстовое и табличное оформление деловых писем.
 */

/** At-правила с блоком `{ ... }`, вырезаемые целиком из `<style>`. */
const STRIP_AT_BLOCKS = new Set(['font-face', 'page']);

/** Однострочные at-правила без блока, вырезаемые целиком из `<style>`. */
const STRIP_AT_STATEMENTS = new Set(['import', 'charset', 'namespace']);

/** Максимальное число итераций раскрытия CSS backslash-экранирования до fail-closed сброса. */
const MAX_ESCAPE_PASSES = 4;

/**
 * Регулярное выражение финального fail-closed барьера и отбора опасных CSS-деклараций.
 * Использует границу `(?:^|[^a-z0-9_-])` вместо `\b`, чтобы корректно ловить vendor-префиксы
 * вроде `-webkit-image-set(`, `-moz-binding:` и `-webkit-filter:`.
 */
const DANGEROUS_CSS_RE =
  /@import|@font-face|@page|@charset|@namespace|(?:^|[^a-z0-9_-])(?:url|image-set|-webkit-image-set|src|expression)\s*\(|(?:^|[^a-z0-9_-])(?:behavior|-moz-binding|filter|-webkit-filter|backdrop-filter|-webkit-backdrop-filter)\s*:|file:|javascript:|vbscript:|data:|blob:/i;

/** Признак потенциального выхода из RAWTEXT-тега `<style>` после раскрытия CSS-escapes (mXSS). */
const STYLE_BREAKOUT_RE = /<\//;

/** Удаляет C0-управляющие символы (кроме `\t`, `\n`, `\r`) и DEL (`0x7F`). */
function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      continue;
    }
    out += input[i]!;
  }
  return out;
}

/** Итеративно (O(N), без ReDoS) вырезает CSS-комментарии `/*...*\/` и незакрытый хвост `/*...`. */
function stripCssComments(input: string): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const start = input.indexOf('/*', i);
    if (start === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, start);
    const end = input.indexOf('*/', start + 2);
    if (end === -1) break;
    i = end + 2;
  }
  return out;
}

/** Раскрывает один уровень CSS backslash-escapes (CSS Syntax Level 3 §4.3.7) и переносы строк `\\\n`. */
function decodeCssEscapesOnce(input: string): string {
  const joined = input.replace(/\\(?:\r\n|[\r\n\f])/g, '');
  return joined.replace(
    /\\([0-9a-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[\s\S])/g,
    (_full, seq: string) => {
      if (/^[0-9a-fA-F]/.test(seq)) {
        const hex = seq.replace(/(?:\r\n|[ \t\r\n\f])$/, '');
        const codePoint = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(codePoint) ||
          codePoint === 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return '\ufffd';
        }
        return String.fromCodePoint(codePoint);
      }
      return seq;
    },
  );
}

/**
 * Приводит CSS к канонической форме: удаляет C0-символы, комментарии и многоуровневые
 * backslash-экранирования до стабилизации (или возвращает `null` при аномальной вложенности).
 */
function normalizeCss(rawCss: string): string | null {
  let current = stripCssComments(stripControlChars(rawCss));
  for (let pass = 0; pass < MAX_ESCAPE_PASSES; pass++) {
    if (!current.includes('\\')) return current;
    const next = stripCssComments(stripControlChars(decodeCssEscapesOnce(current)));
    if (next === current) return current.includes('\\') ? null : current;
    current = next;
  }
  return current.includes('\\') ? null : current;
}

/** Возвращает индекс закрывающей кавычки CSS-строки (или перевода строки / конца входа). */
function scanQuotedEnd(css: string, start: number): number {
  const quote = css[start]!;
  for (let i = start + 1; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === quote || ch === '\n' || ch === '\r') return i;
  }
  return css.length - 1;
}

/** Читает имя CSS at-правила сразу после `@` и возвращает его в нижнем регистре и конечный индекс. */
function readAtRuleName(css: string, atIndex: number): { name: string; end: number } {
  let end = atIndex + 1;
  while (end < css.length && /[a-zA-Z0-9_-]/.test(css[end]!)) {
    end += 1;
  }
  return { name: css.slice(atIndex + 1, end).toLowerCase(), end };
}

/** Пропускает `{ ... }` блок CSS с подсчётом вложенности и учётом кавычек; возвращает индекс после `}`. */
function skipBalancedBlock(css: string, openBraceIndex: number): number {
  let depth = 1;
  let i = openBraceIndex + 1;
  while (i < css.length && depth > 0) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      i = scanQuotedEnd(css, i) + 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    i += 1;
  }
  return i;
}

/** Вырезает из блочного CSS запрещённые at-правила (`@font-face`, `@page`, `@import`, `@charset`, `@namespace`). */
function stripForbiddenAtRules(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      const end = scanQuotedEnd(css, i);
      out += css.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (ch === '@') {
      const { name, end } = readAtRuleName(css, i);
      if (STRIP_AT_BLOCKS.has(name)) {
        i = skipBlockAtRule(css, end);
        continue;
      }
      if (STRIP_AT_STATEMENTS.has(name)) {
        i = skipStatementAtRule(css, end);
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Пропускает блочное at-правило (`@font-face { ... }`, `@page { ... }`) до закрывающей `}` (или `;`). */
function skipBlockAtRule(css: string, from: number): number {
  let i = from;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      i = scanQuotedEnd(css, i) + 1;
      continue;
    }
    if (ch === ';') return i + 1;
    if (ch === '{') return skipBalancedBlock(css, i);
    i += 1;
  }
  return css.length;
}

/** Пропускает однострочное at-правило (`@import ...;`, `@charset`, `@namespace`) до `;`, `\n` или `}` (не съедая `}`). */
function skipStatementAtRule(css: string, from: number): number {
  let i = from;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      i = scanQuotedEnd(css, i) + 1;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') return i + 1;
    if (ch === '{') return skipBalancedBlock(css, i);
    if (ch === '}') return i;
    i += 1;
  }
  return css.length;
}

/** Итеративно очищает опасные декларации внутри всех `{ ... }` блоков CSS без рекурсии. */
function filterBlockCssDeclarations(css: string): string {
  const stack: string[] = [''];
  let segment = '';
  let parenDepth = 0;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      const end = scanQuotedEnd(css, i);
      segment += css.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      segment += ch;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      segment += ch;
      continue;
    }
    if (parenDepth > 0) {
      segment += ch;
      continue;
    }
    if (ch === ';') {
      if (!DANGEROUS_CSS_RE.test(segment)) {
        stack[stack.length - 1] += `${segment};`;
      }
      segment = '';
      continue;
    }
    if (ch === '{') {
      stack[stack.length - 1] += `${segment}{`;
      segment = '';
      stack.push('');
      continue;
    }
    if (ch === '}') {
      if (stack.length > 1) {
        if (segment.length > 0 && !DANGEROUS_CSS_RE.test(segment)) {
          stack[stack.length - 1] += segment;
        }
        segment = '';
        const body = stack.pop()!;
        stack[stack.length - 1] += `${body}}`;
      } else {
        if (!DANGEROUS_CSS_RE.test(segment)) stack[0] += segment;
        segment = '';
      }
      continue;
    }
    segment += ch;
  }

  if (segment.length > 0 && !DANGEROUS_CSS_RE.test(segment)) {
    stack[stack.length - 1] += segment;
  }
  while (stack.length > 1) {
    const tail = stack.pop()!;
    stack[stack.length - 1] += `${tail}}`;
  }
  return stack[0]!;
}

/** Очищает список inline-деклараций `style="..."`, сохраняя безопасное оформление текста и таблиц. */
function filterInlineCssDeclarations(css: string): string {
  const kept: string[] = [];
  let segment = '';
  let parenDepth = 0;

  const flush = (): void => {
    const trimmed = segment.trim();
    if (trimmed.length > 0 && !DANGEROUS_CSS_RE.test(trimmed) && !/[{}@]/.test(trimmed)) {
      kept.push(trimmed);
    }
    segment = '';
  };

  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      const end = scanQuotedEnd(css, i);
      segment += css.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      segment += ch;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      segment += ch;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      flush();
      continue;
    }
    segment += ch;
  }
  flush();
  return kept.join(';');
}

/**
 * Санитизирует CSS-код в режиме fail-closed:
 * - `mode === 'block'`: содержимое `<style>` (вырезает `@import`, `@charset`, `@namespace`,
 *   `@font-face { ... }`, `@page { ... }` и любые декларации с `url()`, `image-set()`,
 *   `src()`, `expression()`, `behavior`, `-moz-binding`, `filter`, `backdrop-filter`);
 * - `mode === 'inline'`: значение атрибута `style="..."` (вырезает опасные декларации).
 * Если после очистки на повторно нормализованной контрольной копии остаётся хоть один
 * запрещённый токен (или `</` в блочном режиме), возвращает `''` (fail-closed).
 */
export function sanitizeCss(rawCss: string, mode: 'block' | 'inline'): string {
  if (rawCss.length === 0) return '';
  const normalized = normalizeCss(rawCss);
  if (normalized === null) return '';
  if (mode === 'block' && STYLE_BREAKOUT_RE.test(normalized)) return '';

  const cleaned =
    mode === 'block'
      ? filterBlockCssDeclarations(stripForbiddenAtRules(normalized))
      : filterInlineCssDeclarations(normalized);

  if (cleaned.trim().length === 0) return '';

  // Финальный fail-closed барьер на повторно нормализованной контрольной копии.
  const verificationCopy = normalizeCss(cleaned);
  if (verificationCopy === null) return '';
  if (DANGEROUS_CSS_RE.test(verificationCopy)) return '';
  if (
    mode === 'block' &&
    (STYLE_BREAKOUT_RE.test(cleaned) || STYLE_BREAKOUT_RE.test(verificationCopy))
  ) {
    return '';
  }
  return cleaned;
}
