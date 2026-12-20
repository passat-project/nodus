import { parseMentionSegments, stripNestedMentionTokensOnce } from '../chat/mention-tokens.js';
import { extractPlainTextFromMarkdown } from '../kb/markdown-sections.js';
import { stripRichTextExtensions } from './rich-text-strip-ext.js';

export { stripRichTextExtensions } from './rich-text-strip-ext.js';
export { stripRichTextKeepLines } from './rich-text-plain-lines.js';

/** Потолок проходов снятия склеенных после разворота пустых `@` токенов (основная вложенность снимается за 1 линейный проход). */
const MAX_MENTION_STRIP_PASSES = 8;

/** Снимает токены `@[label](user:id)` любой глубины вложенности до неподвижной точки за `O(N)`. */
export function stripMentionsFixedPoint(text: string): string {
  let out = text;
  for (let pass = 0; pass < MAX_MENTION_STRIP_PASSES; pass += 1) {
    const next = stripNestedMentionTokensOnce(out);
    if (next === out) return out;
    out = next;
  }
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
  // 1. Сначала снимаем @упоминания до неподвижной точки.
  let out = stripMentionsFixedPoint(text);
  // 2. Снимаем кастомные расширения Nodus (цвета, маркер, подчёркивание) и GFM Markdown.
  out = extractPlainTextFromMarkdown(stripRichTextExtensions(out));
  // 3. Повторно снимаем @упоминания после очистки разметки (защита от склейки @{c:red}[](user:all){/c}).
  return stripMentionsFixedPoint(out).replace(/\s+/gu, ' ').trim();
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
  if (!text || (!text.includes('`') && !text.includes('~~~'))) return text;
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
