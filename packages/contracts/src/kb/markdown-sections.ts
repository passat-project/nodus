import { KB_FILE_TOKEN_PREFIX } from './kb-primitives.schemas.js';
import { cleanKbHeadingInlineText } from './markdown-entities.js';
import { stripRichTextExtensions } from '../rich-text/rich-text-strip-ext.js';

/**
 * Детерминированный линейный (`O(N)`) разбор Markdown по главам и очистка текста (#1208, ADR-0059).
 *
 * Все операции избегают нелинейных регулярных выражений с перекрывающимися квантификаторами
 * (защита от ReDoS на документах до `KB_LIMITS.pageContentMax = 500_000` символов).
 *
 * Одна чистая реализация для трёх потребителей:
 * 1. Оглавление статьи (TOC) и якорные ссылки `#slug` на фронте (Фаза 1).
 * 2. Подготовка plain-text тела для FTS-проекции `search_documents` (Фаза 1).
 * 3. Разбивка на смысловые RAG-чанки с хлебными крошками заголовков (Фаза 2, #1209).
 */

/** Таблица транслитерации кириллицы в ASCII для устойчивых якорных ссылок глав. */
const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/** Секция статьи, выделенная по заголовку Markdown (H1–H3). */
export interface KbMarkdownSection {
  /** Уникальный slug-якорь внутри статьи (`vvedenie`, `vvedenie-2`). */
  id: string;
  /** Уровень заголовка (1..3); 0 — вводный блок до первого заголовка. */
  level: 0 | 1 | 2 | 3;
  /** Текст заголовка без Markdown-разметки (пустой для вводного блока). */
  title: string;
  /** Иерархия заголовков до этой секции включительно (хлебные крошки для RAG). */
  breadcrumbs: string[];
  /** Markdown-содержимое секции без строки самого заголовка. */
  bodyMarkdown: string;
}

/** Пункт оглавления статьи (только явные заголовки H1–H3). */
export interface KbTocItem {
  id: string;
  level: 1 | 2 | 3;
  title: string;
}

/** Максимальная длина slug-якоря заголовка H1–H3 (единая для оглавления TOC и DOM-ридера). */
export const KB_HEADING_SLUG_MAX = 64;

/** Регулярное выражение для удаления внутренних токенов файлов `nodus-file://<uuid>`. */
const FILE_TOKEN_RE = new RegExp(`${KB_FILE_TOKEN_PREFIX}[0-9a-f-]+`, 'giu');

/** Названия служебных выносок GitHub Alerts в верхнем регистре. */
const ALERT_TAGS = new Set(['[!NOTE]', '[!TIP]', '[!IMPORTANT]', '[!WARNING]']);

/**
 * Транслитерирует произвольный заголовок или название базы в безопасный ASCII-slug.
 * Используется для якорей оглавления и базовых slug пространств.
 */
export function slugifyKbText(input: string, maxLength = 80, fallback = 'section'): string {
  const lowered = input.trim().toLowerCase();
  let transliterated = '';
  for (const ch of lowered) {
    transliterated += CYRILLIC_TO_LATIN[ch] ?? ch;
  }
  const normalized = trimDashes(
    trimDashes(transliterated.replace(/[^a-z0-9]+/gu, '-')).slice(0, maxLength),
  );
  return normalized || fallback;
}

/** Срезает ведущие и хвостовые дефисы за линейное время. */
function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '-') start += 1;
  while (end > start && value[end - 1] === '-') end -= 1;
  return value.slice(start, end);
}

/** Срезает хвостовые символы `#` и пробелы у ATX-заголовка Markdown за `O(L)`. */
function trimTrailingHeadingHashes(raw: string): string {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end -= 1;
  const beforeHashes = end;
  while (end > 0 && raw[end - 1] === '#') end -= 1;
  // Закрывающие `#` считаются разметкой ATX-заголовка, только если они отделены пробелом или занимают всю строку.
  if (end < beforeHashes && (end === 0 || raw[end - 1] === ' ' || raw[end - 1] === '\t')) {
    while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end -= 1;
    return raw.slice(0, end);
  }
  return raw.slice(0, beforeHashes);
}

/**
 * Линейный (`O(N)`) однопроходный разбор Markdown-картинок `![alt](url)` и ссылок `[label](url)`
 * в пределах одной строки с монотонными указателями (исключает квадратичный backtracking).
 */
function stripMarkdownLinksInLine(line: string, imageSuffix = ''): string {
  const n = line.length;
  let out = '';
  let i = 0;
  let nextCloseBracket = -1;
  let nextCloseParen = -1;

  while (i < n) {
    const isImage = line[i] === '!' && i + 1 < n && line[i + 1] === '[';
    const isLink = line[i] === '[';
    if (isImage || isLink) {
      const openBracket = isImage ? i + 1 : i;
      if (nextCloseBracket <= openBracket) {
        const found = line.indexOf(']', openBracket + 1);
        nextCloseBracket = found === -1 ? n + 1 : found;
      }
      if (nextCloseBracket < n && nextCloseBracket + 1 < n && line[nextCloseBracket + 1] === '(') {
        if (nextCloseParen <= nextCloseBracket + 1) {
          const found = line.indexOf(')', nextCloseBracket + 2);
          nextCloseParen = found === -1 ? n + 1 : found;
        }
        if (nextCloseParen < n) {
          const label = line.slice(openBracket + 1, nextCloseBracket);
          if (isImage || label.length > 0) {
            out += label;
            if (isImage && imageSuffix) out += imageSuffix;
            i = nextCloseParen + 1;
            continue;
          }
        }
      }
    }
    out += line[i]!;
    i += 1;
  }
  return out;
}

/** Снимает встроенную Markdown-разметку, цветовые расширения и HTML-сущности со строки заголовка (#1917). */
const stripInlineFormatting = (text: string): string =>
  cleanKbHeadingInlineText(text, stripMarkdownLinksInLine);

/** Проверяет, является ли очищенная строка разделителем заголовка GFM-таблицы (`| --- | :---: |`). */
function isTableDividerLine(trimmed: string): boolean {
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  let hasDashSegment = false;
  let dashCount = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '-') {
      dashCount += 1;
      hasDashSegment = true;
    } else if (ch === '|' || ch === ':' || ch === ' ' || ch === '\t') {
      dashCount = 0;
    } else {
      return false;
    }
  }
  return hasDashSegment && dashCount >= 0;
}

/** Проверяет, является ли очищенная строка горизонтальной линией (`---`, `***`, `___`). */
function isHorizontalRuleLine(trimmed: string): boolean {
  if (trimmed.length < 3) return false;
  const marker = trimmed[0]!;
  if (marker !== '-' && marker !== '*' && marker !== '_') return false;
  let count = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === marker) count += 1;
    else if (ch !== ' ' && ch !== '\t') return false;
  }
  return count >= 3;
}

/** Снимает ведущие блочные префиксы Markdown со строки (цитаты, списки, чекбоксы, заголовки). */
function stripLineBlockPrefix(trimmed: string): string {
  if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) return '';
  if (isTableDividerLine(trimmed) || isHorizontalRuleLine(trimmed)) return '';

  let s = trimmed;
  // Снимаем все вложенные уровни цитат (`> > ...`), чтобы экранированный `\+ `
  // внутри вложенной цитаты корректно очищался без утечки слэша (#1753).
  while (s.startsWith('>')) {
    s = s.slice(1).trimStart();
    if (ALERT_TAGS.has(s.toUpperCase())) return '';
  }

  // Заголовки `#..###### `.
  let hashes = 0;
  while (hashes < 6 && hashes < s.length && s[hashes] === '#') hashes += 1;
  if (hashes > 0 && hashes < s.length && (s[hashes] === ' ' || s[hashes] === '\t')) {
    return trimTrailingHeadingHashes(s.slice(hashes + 1).trimStart());
  }

  // Маркированные списки и чек-листы `- [x] `, `- `, `* `, `+ `.
  if (
    s.length >= 2 &&
    (s[0] === '-' || s[0] === '*' || s[0] === '+') &&
    (s[1] === ' ' || s[1] === '\t')
  ) {
    s = s.slice(2).trimStart();
    if (
      s.length >= 4 &&
      s[0] === '[' &&
      (s[1] === ' ' || s[1] === 'x' || s[1] === 'X') &&
      s[2] === ']' &&
      (s[3] === ' ' || s[3] === '\t')
    ) {
      return s.slice(4).trimStart();
    }
    return s;
  }

  // Нумерованные списки `1. `.
  let digits = 0;
  while (digits < s.length && s[digits]! >= '0' && s[digits]! <= '9') digits += 1;
  if (
    digits > 0 &&
    digits + 1 < s.length &&
    s[digits] === '.' &&
    (s[digits + 1] === ' ' || s[digits + 1] === '\t')
  ) {
    return s.slice(digits + 2).trimStart();
  }

  return s;
}

/**
 * Разбивает Markdown-документ на секции по заголовкам H1–H3, игнорируя
 * строки `#` внутри fenced-блоков кода (``` / ~~~).
 */
export function splitMarkdownIntoSections(markdown: string): KbMarkdownSection[] {
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  const sections: KbMarkdownSection[] = [];
  const usedIds = new Map<string, number>();
  const headingStack: string[] = [];

  let currentLevel: 0 | 1 | 2 | 3 = 0;
  let currentTitle = '';
  let currentId = 'intro';
  let currentBreadcrumbs: string[] = [];
  let buffer: string[] = [];
  let inFence = false;
  let fenceMarker = '';

  const nextUniqueId = (title: string): string => {
    const base = slugifyKbText(title, KB_HEADING_SLUG_MAX, 'section');
    const seen = usedIds.get(base) ?? 0;
    usedIds.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };

  const flush = (): void => {
    const bodyMarkdown = buffer.join('\n').trim();
    if (currentLevel === 0 && bodyMarkdown === '') {
      buffer = [];
      return;
    }
    sections.push({
      id: currentId,
      level: currentLevel,
      title: currentTitle,
      breadcrumbs: [...currentBreadcrumbs],
      bodyMarkdown,
    });
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const marker = trimmed[0]!;
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      let hashes = 0;
      while (hashes < 3 && hashes < line.length && line[hashes] === '#') hashes += 1;
      if (hashes > 0 && hashes < line.length && (line[hashes] === ' ' || line[hashes] === '\t')) {
        const rawHeading = trimTrailingHeadingHashes(line.slice(hashes + 1).trimStart());
        if (rawHeading.length > 0) {
          flush();
          const level = hashes as 1 | 2 | 3;
          const cleanTitle = stripInlineFormatting(rawHeading);
          headingStack.length = level - 1;
          headingStack[level - 1] = cleanTitle;
          currentLevel = level;
          currentTitle = cleanTitle;
          currentId = nextUniqueId(cleanTitle);
          currentBreadcrumbs = headingStack.filter((item): item is string => Boolean(item));
          continue;
        }
      }
    }
    buffer.push(line);
  }

  flush();
  return sections;
}

/** Извлекает оглавление статьи (заголовки H1–H3 с уникальными якорями). */
export function extractMarkdownToc(markdown: string): KbTocItem[] {
  return splitMarkdownIntoSections(markdown)
    .filter((section): section is KbMarkdownSection & { level: 1 | 2 | 3 } => section.level > 0)
    .map((section) => ({
      id: section.id,
      level: section.level,
      title: section.title,
    }));
}

/** Строка-разделитель GFM-таблицы (`| --- | :---: | ---: |` или `--- | ---`). */
const GFM_TABLE_SEPARATOR_RE =
  /^(?:\|\s*:?-{1,}:?\s*){1,}\|$|^\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+$/u;

/**
 * Очищает Markdown в читаемый plain-text для FTS-индексации и сниппетов за линейное время:
 * убирает маркеры разметки, строки-разделители таблиц, `nodus-file://`-ссылки и служебные теги выносок.
 */
export function extractPlainTextFromMarkdown(markdown: string, maxLength?: number): string {
  const lines = stripRichTextExtensions(markdown).replace(/\r\n/gu, '\n').split('\n');
  const parts: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Вырезаем строку-разделитель заголовка GFM-таблицы, чтобы в превью/поиске не оставались «---».
    if (GFM_TABLE_SEPARATOR_RE.test(trimmed)) continue;
    const withoutPrefix = stripLineBlockPrefix(trimmed);
    if (!withoutPrefix) continue;
    const stripped = stripMarkdownLinksInLine(withoutPrefix, ' ')
      .replace(FILE_TOKEN_RE, '')
      // Экранированные inline-символы (`\*`) остаются видимыми: снимаем слэш,
      // но не вырезаем сам символ как Markdown-разметку.
      .replace(/(\\)?([|`*_~])/gu, (_match, slash: string | undefined, ch: string) =>
        slash ? ch : ' ',
      )
      // Снимаем экранирование ведущих блочных маркеров `\-`, `\*`, `\+`, `\#` и `10\.`/`10\)`
      // (включая одиночные в конце строки, #1753, #1790, #2005).
      .replace(/^\\(#{1,6}|[-*+])(?=[ \t]|$)/u, '$1')
      .replace(/^(\d{1,9})\\([.)])(?=[ \t]|$)/u, '$1$2')
      // Сохраняем канонический URI папки `portal://project_node/<uuid>` в сниппетах (#1395).
      .replace(/portal:\/\/project node\//gu, 'portal://project_node/');
    if (stripped.trim()) parts.push(stripped);
  }

  const plain = parts.join(' ').replace(/\s+/gu, ' ').trim();
  if (maxLength !== undefined && plain.length > maxLength) {
    return plain.slice(0, maxLength).trimEnd();
  }
  return plain;
}
