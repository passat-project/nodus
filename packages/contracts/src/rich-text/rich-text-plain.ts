import { parseMentionSegments, stripMentionTokens } from '../chat/mention-tokens.js';
import { extractPlainTextFromMarkdown } from '../kb/markdown-sections.js';
import { RICH_TEXT_COLORS } from './rich-text.schemas.js';

/** Шаблон разрешённых токенов цвета для регулярных выражений (без ReDoS). */
const TONE_ALT = RICH_TEXT_COLORS.join('|');

/** Открывающий тег цвета текста `{c:tone}` или фона `{bg:tone}`. */
const COLOR_OPEN_RE = new RegExp(`\\{(c|bg):(${TONE_ALT})\\}`, 'g');
const COLOR_CLOSE_RE = /\{\/(c|bg)\}/g;

/**
 * Снимает парный делимитер (`++` или `==`) в одной строке с правилом
 * CommonMark: сразу после открывающего и перед закрывающим делимитером
 * не должно быть пробела. Работает линейно O(N) без вложенного бэктрекинга.
 */
function stripPairedDelimiter(line: string, delim: '++' | '=='): string {
  if (!line.includes(delim)) return line;
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (
      line[i] === delim[0] &&
      line[i + 1] === delim[1] &&
      i + 2 < line.length &&
      !/\s/.test(line[i + 2]!)
    ) {
      // Ищем ближайший валидный закрывающий делимитер.
      let close = line.indexOf(delim, i + 2);
      while (close !== -1 && /\s/.test(line[close - 1]!)) {
        close = line.indexOf(delim, close + 2);
      }
      if (close !== -1 && close > i + 2) {
        out += line.slice(i + 2, close);
        i = close + 2;
        continue;
      }
    }
    out += line[i]!;
    i += 1;
  }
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

/** Очищает один inline-фрагмент вне кода от `{c:...}`, `{bg:...}`, `++...++`, `==...==`. */
function cleanInlineExtensions(fragment: string): string {
  let out = fragment.replace(COLOR_OPEN_RE, '').replace(COLOR_CLOSE_RE, '');
  out = stripPairedDelimiter(out, '++');
  out = stripPairedDelimiter(out, '==');
  return out;
}

/**
 * Превращает расширенный Markdown (с `@[Имя](user:uuid)`, `{c:tone}`, `{bg:tone}`,
 * `++...++`, `==...==` и стандартным GFM) в чистый человекочитаемый текст.
 *
 * Используется для:
 * - полнотекстового и векторного поиска (`search_documents`, `search_chunks`);
 * - превью в списке бесед, уведомлений, тостов и пин-бара;
 * - серверной проверки частичных цитат (`canonicalQuote`).
 */
export function stripRichTextToPlain(text: string): string {
  if (!text) return '';
  // 1. Сначала снимаем @упоминания до неподвижной точки (защита от склейки нового токена).
  let out = text;
  for (let i = 0; i < 8; i += 1) {
    const next = stripMentionTokens(out);
    if (next === out) break;
    out = next;
  }
  // 2. Снимаем кастомные расширения Nodus (цвета, маркер, подчёркивание).
  out = stripRichTextExtensions(out);
  // 3. Снимаем стандартный GFM Markdown чистой линейной функцией из contracts.
  return extractPlainTextFromMarkdown(out);
}

/** Символы, имеющие специальный смысл в расширенном Markdown Nodus. */
const INLINE_ESCAPE_RE = /([\\*_~`[\]+={}])/g;

/**
 * Экранирует исторический plain-текст (например, `> 500 кПа`, `- 150 мм`, `2*3*4`),
 * чтобы при открытии старого `plain`-сообщения в визуальном Markdown-редакторе оно
 * сохранило буквальный вид и не превратилось неожиданно в цитату, список или курсив.
 * Валидные токены `@[label](user:uuid|all)` при этом сохраняются нетронутыми.
 */
export function escapePlainTextToMarkdown(text: string): string {
  if (!text) return '';
  return parseMentionSegments(text)
    .map((segment) => {
      if (segment.kind === 'mention') {
        return `@[${segment.label}](user:${segment.id})`;
      }
      return escapePlainFragment(segment.value);
    })
    .join('');
}

/** Экранирует обычный текстовый сегмент (вне токенов упоминаний) для Markdown. */
function escapePlainFragment(fragment: string): string {
  return fragment
    .split('\n')
    .map((line) => {
      let escaped = line.replace(INLINE_ESCAPE_RE, '\\$1');
      // Экранируем маркеры блочных конструкций в начале строки.
      escaped = escaped.replace(/^(\s*)(#{1,6}\s)/, '$1\\$2');
      escaped = escaped.replace(/^(\s*)(>)/, '$1\\$2');
      escaped = escaped.replace(/^(\s*)(-\s)/, '$1\\$2');
      escaped = escaped.replace(/^(\s*)(\d+)\.(\s)/, '$1$2\\.$3');
      return escaped;
    })
    .join('\n');
}

/**
 * Убирает блоки кода (fenced ```` ``` ```` и inline `` ` ``) из текста — полезно
 * для серверного извлечения ссылок (`link-extractor.ts`), чтобы URL в примерах
 * кода не порождали OG-превью и записи в витрине «Ссылки».
 */
export function stripCodeFromMarkdown(text: string): string {
  if (!text || !text.includes('`')) return text;
  const lines = text.split('\n');
  let inFence = false;
  const out: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    // Заменяем inline-код пробелом, чтобы не склеивать соседние токены.
    out.push(line.replace(/`[^`\n]+`/g, ' '));
  }
  return out.join('\n');
}
