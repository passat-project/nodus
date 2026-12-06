import { RICH_TEXT_COLORS } from './rich-text.schemas.js';

/** Шаблон разрешённых токенов цвета для регулярных выражений (без ReDoS). */
const TONE_ALT = RICH_TEXT_COLORS.join('|');

/** Открывающий тег цвета текста `{c:tone}` или фона `{bg:tone}`. */
const COLOR_OPEN_RE = new RegExp(`\\{(c|bg):(${TONE_ALT})\\}`, 'g');
const COLOR_CLOSE_RE = /\{\/(c|bg)\}/g;

/**
 * Снимает парный делимитер (`++` или `==`) в одной строке с правилом
 * CommonMark: сразу после открывающего и перед закрывающим делимитером
 * не должно быть пробела. Работает строго за линейное время O(N) через
 * предварительный индекс закрывающих делимитеров и монотонный указатель.
 */
function stripPairedDelimiter(line: string, delim: '++' | '=='): string {
  if (!line.includes(delim)) return line;
  const closers: number[] = [];
  let scan = line.indexOf(delim, 1);
  while (scan !== -1) {
    if (!/\s/.test(line[scan - 1]!)) closers.push(scan);
    scan = line.indexOf(delim, scan + 1);
  }
  if (closers.length === 0) return line;

  let out = '';
  let i = 0;
  let cIdx = 0;
  while (i < line.length) {
    if (
      line[i] === delim[0] &&
      line[i + 1] === delim[1] &&
      i + 2 < line.length &&
      !/\s/.test(line[i + 2]!)
    ) {
      while (cIdx < closers.length && closers[cIdx]! <= i + 2) cIdx += 1;
      if (cIdx < closers.length) {
        const close = closers[cIdx]!;
        out += line.slice(i + 2, close);
        i = close + 2;
        cIdx += 1;
        continue;
      }
    }
    out += line[i]!;
    i += 1;
  }
  return out;
}

/** Очищает один inline-фрагмент вне кода от `{c:...}`, `{bg:...}`, `++...++`, `==...==`. */
function cleanInlineExtensions(fragment: string): string {
  let out = fragment.replace(COLOR_OPEN_RE, '').replace(COLOR_CLOSE_RE, '');
  out = stripPairedDelimiter(out, '++');
  out = stripPairedDelimiter(out, '==');
  return out;
}

/**
 * Снимает кастомные теги `{c:tone}...{/c}`, `{bg:tone}...{/bg}`, `++...++`, `==...==`
 * без удаления содержимого внутри них (и без влияния на блоки кода).
 */
export function stripRichTextExtensions(text: string): string {
  if (!text) return '';
  const lines = text.split('\n');
  let inFence = false;
  const result: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      result.push(rawLine);
      continue;
    }
    if (inFence) {
      result.push(rawLine);
      continue;
    }
    // Проходим по сегментам вне инлайн-кода (`...`).
    let lineOut = '';
    let pos = 0;
    while (pos < rawLine.length) {
      const tick = rawLine.indexOf('`', pos);
      if (tick === -1) {
        lineOut += cleanInlineExtensions(rawLine.slice(pos));
        break;
      }
      if (tick > pos) {
        lineOut += cleanInlineExtensions(rawLine.slice(pos, tick));
      }
      const closeTick = rawLine.indexOf('`', tick + 1);
      if (closeTick === -1) {
        lineOut += cleanInlineExtensions(rawLine.slice(tick));
        break;
      }
      lineOut += rawLine.slice(tick, closeTick + 1);
      pos = closeTick + 1;
    }
    result.push(lineOut);
  }

  return result.join('\n');
}
