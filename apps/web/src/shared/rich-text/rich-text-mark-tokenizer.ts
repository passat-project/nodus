import { RICH_TEXT_COLORS } from '@nodus/contracts';

const TONE_ALT = RICH_TEXT_COLORS.join('|');
export const COLOR_OPEN_START_RE = new RegExp(`^\\{c:(${TONE_ALT})\\}`);
export const BG_OPEN_START_RE = new RegExp(`^\\{bg:(${TONE_ALT})\\}`);

/** Потолок вложенности кастомных марок в Tiptap-токенайзере (защита от O(N²) / DoS). */
export const MAX_MARK_DEPTH = 8;
/** Максимальная длина одного inline-форматированного фрагмента (защита от O(N²) на 500 КБ БЗ). */
export const MAX_INLINE_SPAN = 4096;

let currentMarkDepth = 0;

/** Проверяет, исчерпан ли лимит глубины вложенности при разборе inline-марок. */
export function isMarkDepthExceeded(): boolean {
  return currentMarkDepth >= MAX_MARK_DEPTH;
}

/** Запускает `lexer.inlineTokens` под контролем глубины вложенности. */
export function tokenizeInnerBounded<T>(fn: () => T): T {
  currentMarkDepth += 1;
  try {
    return fn();
  } finally {
    currentMarkDepth -= 1;
  }
}

/**
 * Находит парный закрывающий тег `{/c}` или `{/bg}` в пределах окна `MAX_INLINE_SPAN`
 * (без пересечения границы абзаца `\n\n`) и глубины `MAX_MARK_DEPTH`.
 * Не пересканирует `closeTag`, пока текущая позиция левее уже найденного `nextClose`.
 */
export function findPairedCloseIndex(
  src: string,
  openPrefix: string,
  closeTag: string,
  from: number,
): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  const paraBreak = src.indexOf('\n\n', from);
  const limit = Math.min(
    src.length,
    from + MAX_INLINE_SPAN,
    paraBreak === -1 ? src.length : paraBreak,
  );
  let depth = 1;
  let pos = from;
  let nextClose = src.indexOf(closeTag, pos);
  if (nextClose === -1 || nextClose > limit) return -1;
  let nextOpen = src.indexOf(openPrefix, pos);

  while (pos < limit) {
    if (nextClose === -1 || nextClose > limit) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      if (depth > MAX_MARK_DEPTH) return -1;
      pos = nextOpen + openPrefix.length;
      nextOpen = src.indexOf(openPrefix, pos);
    } else {
      depth -= 1;
      if (depth === 0) return nextClose;
      pos = nextClose + closeTag.length;
      nextClose = src.indexOf(closeTag, pos);
    }
  }
  return -1;
}

/**
 * Находит первую позицию `{c:` или `{bg:`, для которой существует валидный парный закрывающий тег
 * в пределах `MAX_INLINE_SPAN`. Если ближайший закрывающий дальше окна — прыгает к границе окна
 * за O(1), исключая квадратичный скан на `"{c:red}".repeat(14000) + "{/c}"`.
 */
export function findTagStart(
  src: string,
  openPrefix: string,
  closeTag: string,
  openRe: RegExp,
): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  let pos = 0;
  let nextClose = src.indexOf(closeTag, 0);
  if (nextClose === -1) return -1;

  while (pos < src.length) {
    const idx = src.indexOf(openPrefix, pos);
    if (idx === -1) return -1;
    if (nextClose < idx + openPrefix.length) {
      nextClose = src.indexOf(closeTag, idx + openPrefix.length);
      if (nextClose === -1) return -1;
    }
    if (nextClose - idx > MAX_INLINE_SPAN) {
      // Ни один открывающий левее `nextClose - MAX_INLINE_SPAN` не сможет закрыться этим тегом.
      pos = Math.max(idx + openPrefix.length, nextClose - MAX_INLINE_SPAN);
      continue;
    }
    const openMatch = openRe.exec(src.slice(idx, idx + 16));
    if (openMatch) {
      const bodyStart = idx + openMatch[0].length;
      if (findPairedCloseIndex(src, openPrefix, closeTag, bodyStart) !== -1) {
        return idx;
      }
    }
    pos = idx + openPrefix.length;
  }
  return -1;
}

/** Ищет первый валидный закрывающий `++`/`==` (без пробела и того же символа перед ним) в `[from, limit)`. */
function findFirstValidCloser(
  src: string,
  delim: '++' | '==',
  from: number,
  limit: number,
): number {
  let pos = src.indexOf(delim, from);
  while (pos !== -1 && pos < limit) {
    const prev = src[pos - 1]!;
    if (prev !== delim[0] && !/[\s\n]/.test(prev)) return pos;
    pos = src.indexOf(delim, pos + 2);
  }
  return -1;
}

/**
 * Ищет валидный парный `++` или `==` в текущей строке (в пределах `MAX_INLINE_SPAN`,
 * без бэктрекинга regex и без пересечения `\n`).
 */
export function findInlineDelimClose(src: string, delim: '++' | '=='): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  if (!src.startsWith(delim) || src.length < 5) return -1;
  const firstCh = src[2]!;
  if (firstCh === delim[0] || /[\s\n]/.test(firstCh)) return -1;
  const nl = src.indexOf('\n', 2);
  const lineEnd = nl === -1 ? src.length : nl;
  const limit = Math.min(lineEnd, 2 + MAX_INLINE_SPAN);
  return findFirstValidCloser(src, delim, 3, limit);
}

/**
 * Находит первую позицию `++`/`==`, у которой на ТОЙ ЖЕ строке (в пределах `MAX_INLINE_SPAN`)
 * есть валидный закрывающий делимитер. Строки без валидных закрывающих пропускаются целиком
 * за O(N) (защита от `"++a ".repeat(25000) + "\n++b++"`).
 */
export function findDelimStart(src: string, delim: '++' | '=='): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  let pos = 0;

  while (pos < src.length) {
    const idx = src.indexOf(delim, pos);
    if (idx === -1) return -1;
    const nl = src.indexOf('\n', idx);
    const lineEnd = nl === -1 ? src.length : nl;
    const firstCloser = findFirstValidCloser(src, delim, idx + 3, lineEnd);
    if (firstCloser === -1) {
      // На всей оставшейся части строки нет ни одного валидного закрывающего — прыгаем на следующую.
      if (nl === -1) return -1;
      pos = nl + 1;
      continue;
    }
    if (firstCloser - idx > MAX_INLINE_SPAN) {
      // Прыгаем к окну ближайшего валидного закрывающего на этой строке.
      pos = Math.max(idx + 2, firstCloser - MAX_INLINE_SPAN);
      continue;
    }
    const firstCh = idx + 2 < lineEnd ? src[idx + 2]! : '\n';
    if (firstCh !== delim[0] && !/[\s\n]/.test(firstCh)) {
      return idx;
    }
    pos = idx + 2;
  }
  return -1;
}
