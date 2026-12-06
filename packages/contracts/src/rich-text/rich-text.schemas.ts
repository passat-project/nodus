import { z } from 'zod';

/**
 * Семантические цветовые токены rich-text редактора (ADR-0063, #720).
 * Закрытый белый список по модели Notion: каждому токену в CSS-темах
 * назначены отдельные пары оттенков (--rt-text-*, --rt-bg-*) для светлой
 * и тёмной темы с гарантированным контрастом WCAG AA. Произвольные HEX/RGB
 * отклоняются на уровне грамматики.
 */
export const RICH_TEXT_COLORS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
] as const;

export type RichTextColor = (typeof RICH_TEXT_COLORS)[number];

/** Схема валидации имени цветового токена. */
export const richTextColorSchema = z.enum(RICH_TEXT_COLORS);

/** Быстрая проверка принадлежности строки к разрешённой палитре цветов. */
const RICH_TEXT_COLOR_SET = new Set<string>(RICH_TEXT_COLORS);

/** Возвращает true, если строка является валидным токеном цвета rich-text. */
export function isRichTextColor(value: string): value is RichTextColor {
  return RICH_TEXT_COLOR_SET.has(value);
}

/**
 * Формат хранения текста сообщения чата (ADR-0063, #720):
 * - `plain` — исторические сообщения и plain-отправители (без парсинга Markdown,
 *   инженерные строки вида `> 500 кПа` или `- 150 мм` не искажаются);
 * - `markdown` — расширенный безопасный GFM Markdown (жирный, курсив, подчёркивание,
 *   зачёркивание, семантические цвета и маркеры, списки, цитаты, код, ссылки).
 */
export const MESSAGE_TEXT_FORMATS = ['plain', 'markdown'] as const;
export type MessageTextFormat = (typeof MESSAGE_TEXT_FORMATS)[number];

/** Схема формата текста сообщения. */
export const messageTextFormatSchema = z.enum(MESSAGE_TEXT_FORMATS);
