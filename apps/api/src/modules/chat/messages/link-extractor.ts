import { stripCodeFromMarkdown } from '@nodus/contracts';

/**
 * Извлечение URL из текста сообщения (витрина беседы #211): write-time
 * проекция message_links — извлечение при отправке/правке в той же
 * транзакции, списки и счётчики секции «Ссылки» без скана текстов на
 * чтении (модель Telegram/Bitrix24, «не для пилотных объёмов»).
 *
 * Перед поиском URL удаляются fenced и inline блоки кода (#720), чтобы
 * примеры адресов внутри кода не порождали OG-превью и витрину ссылок.
 */

const URL_RE = /https?:\/\/\S+/g;

/** Хвостовые символы, НЕ являющиеся частью адреса в живом тексте. */
const TRAILING_PUNCTUATION = '.,;:!?)]}\'">';

/** Срез хвостовой пунктуации адреса (эквивалент SQL rtrim по множеству). */
function trimTrailing(url: string): string {
  let end = url.length;
  while (end > 0 && TRAILING_PUNCTUATION.includes(url[end - 1]!)) end -= 1;
  return url.slice(0, end);
}

/**
 * URL сообщения в порядке появления (позиция = индекс в массиве).
 * Потологическая защита: не более 50 ссылок (текст ≤ 4000 символов,
 * реальный максимум меньше; кап страхует проекцию от мусорных строк).
 */
export function extractMessageUrls(text: string): string[] {
  const searchable = stripCodeFromMarkdown(text);
  const urls: string[] = [];
  for (const match of searchable.matchAll(URL_RE)) {
    const url = trimTrailing(match[0]);
    if (url.length > 'https://'.length) urls.push(url);
    if (urls.length >= 50) break;
  }
  return urls;
}
