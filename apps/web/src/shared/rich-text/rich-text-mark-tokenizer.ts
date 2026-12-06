import { RICH_TEXT_COLORS } from '@nodus/contracts';

const TONE_ALT = RICH_TEXT_COLORS.join('|');
export const COLOR_OPEN_START_RE = new RegExp(`^\\{c:(${TONE_ALT})\\}`);
export const BG_OPEN_START_RE = new RegExp(`^\\{bg:(${TONE_ALT})\\}`);

/** Потолок вложенности кастомных марок в Tiptap-токенайзере (защита от O(N²) / DoS). */
export const MAX_MARK_DEPTH = 8;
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
 * Находит парный закрывающий тег `{/c}` или `{/bg}` с ограничением глубины `MAX_MARK_DEPTH`.
 * При превышении глубины сразу возвращает `-1` за O(1), защищая от квадратичного скана.
 */
export function findPairedCloseIndex(
  src: string,
  openPrefix: string,
  closeTag: string,
  from: number,
): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  let depth = 1;
  let pos = from;
  while (pos < src.length) {
    const nextClose = src.indexOf(closeTag, pos);
    if (nextClose === -1) return -1;
    const nextOpen = src.indexOf(openPrefix, pos);
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      if (depth > MAX_MARK_DEPTH) return -1;
      pos = nextOpen + openPrefix.length;
    } else {
      depth -= 1;
      if (depth === 0) return nextClose;
      pos = nextClose + closeTag.length;
    }
  }
  return -1;
}

/** Проверяет, есть ли в `src` после `from` хотя бы один валидный закрывающий `++`/`==`. */
export function hasValidDelimCloser(src: string, delim: '++' | '==', from: number): boolean {
  let pos = src.indexOf(delim, from);
  while (pos !== -1) {
    if (pos > 0 && !/[\s\n]/.test(src[pos - 1]!)) return true;
    pos = src.indexOf(delim, pos + 2);
  }
  return false;
}

/** Ищет валидный парный `++` или `==` в текущей строке (без бэктрекинга regex). */
export function findInlineDelimClose(src: string, delim: '++' | '=='): number {
  if (currentMarkDepth >= MAX_MARK_DEPTH) return -1;
  if (!src.startsWith(delim) || src.length < 5) return -1;
  const firstCh = src[2]!;
  if (firstCh === delim[0] || /[\s\n]/.test(firstCh)) return -1;
  const nl = src.indexOf('\n', 2);
  const limit = nl === -1 ? src.length : nl;
  let pos = src.indexOf(delim, 3);
  while (pos !== -1 && pos < limit) {
    const prev = src[pos - 1]!;
    if (prev !== delim[0] && !/\s/.test(prev)) return pos;
    pos = src.indexOf(delim, pos + 2);
  }
  return -1;
}
