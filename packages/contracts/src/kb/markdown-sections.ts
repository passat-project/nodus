import { KB_FILE_TOKEN_PREFIX } from './kb-primitives.schemas.js';

/**
 * Детерминированный разбор Markdown по главам и очистка текста (#1208, ADR-0058).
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
  const normalized = transliterated
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLength)
    .replace(/-+$/gu, '');
  return normalized || fallback;
}

/** Снимает встроенную Markdown-разметку со строки заголовка. */
function stripInlineFormatting(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[`*_~]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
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
    const base = slugifyKbText(title, 64, 'section');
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
    const fenceMatch = /^\s*(```+|~~~+)/u.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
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
      const headingMatch = /^(#{1,3})\s+(.+?)\s*#*$/u.exec(line);
      if (headingMatch) {
        flush();
        const level = headingMatch[1]!.length as 1 | 2 | 3;
        const cleanTitle = stripInlineFormatting(headingMatch[2]!);
        headingStack.length = level - 1;
        headingStack[level - 1] = cleanTitle;
        currentLevel = level;
        currentTitle = cleanTitle;
        currentId = nextUniqueId(cleanTitle);
        currentBreadcrumbs = headingStack.filter((item): item is string => Boolean(item));
        continue;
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

/**
 * Очищает Markdown в читаемый plain-text для FTS-индексации и сниппетов:
 * убирает маркеры разметки, `nodus-file://`-ссылки и служебные теги выносок.
 */
export function extractPlainTextFromMarkdown(markdown: string, maxLength?: number): string {
  const plain = markdown
    .replace(/\r\n/gu, '\n')
    // Убираем синтаксис картинок, оставляя alt-подпись.
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1 ')
    // Ссылки заменяем на их видимый текст.
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    // Внутренние токены файлов не должны попадать в индекс и сниппеты.
    .replace(new RegExp(`${KB_FILE_TOKEN_PREFIX}[0-9a-f-]+`, 'giu'), '')
    // Служебные маркеры GitHub Alerts.
    .replace(/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING)\]\s*/gimu, '')
    // Разделители таблиц и горизонтальные линии.
    .replace(/^\s*\|?(\s*:?-+:?\s*\|)+\s*$/gmu, ' ')
    .replace(/^\s*([-*_]){3,}\s*$/gmu, ' ')
    // Ограждения кодовых блоков и маркеры заголовков/списков/цитат.
    .replace(/```[^\n]*|~~~[^\n]*/gu, ' ')
    .replace(/^\s*#{1,6}\s+/gmu, '')
    .replace(/^\s*>\s?/gmu, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gmu, '')
    .replace(/^\s*[-*+]\s+/gmu, '')
    .replace(/^\s*\d+\.\s+/gmu, '')
    .replace(/[|`*_~]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  if (maxLength !== undefined && plain.length > maxLength) {
    return plain.slice(0, maxLength).trimEnd();
  }
  return plain;
}
