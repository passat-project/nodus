import { DEFAULT_MAX_MESSAGE_URLS, extractHttpUrlsFromText } from '@nodus/contracts';

/**
 * Извлечение URL из текста сообщения (витрина беседы #211, #720, #1643):
 * write-time проекция `message_links` и обогащение превью ссылок используют
 * единый Markdown-осведомлённый парсер из `@nodus/contracts`, чтобы сервер
 * и клиент всегда извлекали идентичный чистый URL без склейки `[url](url)`.
 *
 * Потолочная защита: не более 50 ссылок (текст ≤ 16 000 символов, кап страхует
 * проекцию от мусорных строк).
 */
export function extractMessageUrls(text: string): string[] {
  return extractHttpUrlsFromText(text, DEFAULT_MAX_MESSAGE_URLS);
}
