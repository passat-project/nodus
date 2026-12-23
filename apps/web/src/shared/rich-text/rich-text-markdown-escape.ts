/**
 * Экранирование ведущих блочных маркеров Markdown для редактора/просмотра Nodus
 * (#1753, #1790). Чистый модуль без Tiptap/React: используется и в лёгком
 * `RichTextView`, и в сериализации/загрузке редакторов.
 */

const LEADING_PLUS_LIST_RE = /^(\s*(?:>\s?)*)\+([ \t])/;
const LEADING_HEADING_RE = /^(\s*(?:>\s?)*)(#{1,6})([ \t])/;
const FENCE_RE = /^\s*(?:```|~~~)/;

/** Тип профиля форматирования: чат (без заголовков) или документ (H2–H3). */
export type RichTextMarkdownProfile = 'chat' | 'document';

/** Применяет transform к строкам вне fenced-блоков кода. */
function mapLinesOutsideFences(markdown: string, transform: (line: string) => string): string {
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      return inFence ? line : transform(line);
    })
    .join('\n');
}

/**
 * Экранирует буквальный маркер `+ ` в начале строки или внутри цитаты `> + `
 * (вне fenced-блоков кода) при сериализации Markdown (`+ текст` → `\+ текст`, #1753),
 * чтобы `remark-gfm` при показе и `marked` при повторной правке не превратили строку
 * в `<ul>`. Двойной плюс (`++текст++`, `++задача`) не затрагивается.
 */
export function escapeLeadingPlusListLines(markdown: string): string {
  if (!markdown || !markdown.includes('+')) return markdown;
  return mapLinesOutsideFences(markdown, (line) => line.replace(LEADING_PLUS_LIST_RE, '$1\\+$2'));
}

/**
 * Экранирует ведущие литеральные `# ` (ATX-заголовки) вне fenced-блоков кода,
 * кроме разрешённых уровней из `keepLevels` (#1790). Обратная операция для
 * `extractPlainTextFromMarkdown` возвращает `# ` в читаемый текст.
 */
export function escapeLeadingHeadingLines(
  markdown: string,
  keepLevels: readonly number[] = [],
): string {
  if (!markdown || !markdown.includes('#')) return markdown;
  const keep = new Set(keepLevels);
  return mapLinesOutsideFences(markdown, (line) =>
    line.replace(LEADING_HEADING_RE, (match, prefix: string, hashes: string, space: string) =>
      keep.has(hashes.length) ? match : `${prefix}\\${hashes}${space}`,
    ),
  );
}

/**
 * Нормализует ведущие литеральные маркеры Markdown под профиль редактора/просмотра (#1790):
 * - `+ ` всегда остаётся плюсом (#1753), как и вход/повторная правка;
 * - `# ` (и любые заголовки в `chat`) не превращаются в неподдерживаемый узел или
 *   скрытую разметку: в `chat` экранируются все уровни, в `document` — кроме H2–H3;
 * - `- `, `* ` и `## ` (`document`) остаются штатной разметкой списков/заголовков.
 *
 * Идемпотентна: уже экранированные `\+ ` и `\# ` не трогает.
 */
export function escapeRichTextMarkers(markdown: string, profile: RichTextMarkdownProfile): string {
  if (!markdown) return markdown;
  const withPlus = escapeLeadingPlusListLines(markdown);
  return escapeLeadingHeadingLines(withPlus, profile === 'document' ? [2, 3] : []);
}
