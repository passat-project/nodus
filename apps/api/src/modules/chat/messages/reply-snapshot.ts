import {
  stripMentionTokens,
  stripRichTextToPlain,
  truncateMentionText,
  type MessageTextFormat,
} from '@nodus/contracts';

import type { ReplySnapshotValue } from './message-reply-preview.js';

/** Усечение сниппета цитаты и частичной цитаты (мок: REPLY_SNIPPET_MAX = 160). */
export const REPLY_SNIPPET_MAX = 160;

export interface ReplyOriginalInput {
  authorId: string;
  text: string;
  /** Формат текста оригинала (#720, ADR-0063): markdown чистится до plain в цитате. */
  textFormat?: MessageTextFormat;
  deleted: boolean;
  /** Вид первого вложения — подпись «Фото»/«Видео»/«Голосовое»/«Файл»/«Стикер» в цитате без текста. */
  attachmentKind: 'image' | 'video' | 'voice' | 'file' | 'sticker' | null;
  /** Длительность голосового оригинала в мс (#1172) для подписи цитаты. */
  voiceDurationMs?: number | null;
  /** #288: оригинал-стикер — fileId для мини-глифа в цитате (url строится
   *  ПОДПИСЬЮ при чтении: замороженный снапшот не хранит протухающие ссылки)
   *  и первый эмодзи пака. */
  stickerFileId: string | null;
  stickerEmoji: string | null;
  stickerMime: string | null;
}

/** Отображаемая форма: любые пробельные серии (в т.ч. невидимые U+FEFF,
 *  NBSP) → один пробел, токены упоминаний → подписи чипов (как в пузыре и
 *  в выделении браузера). Пробелы — ДО токенов (подпись не содержит
 *  перевода строки: схлопнутый `\n` иначе собрал бы токен заново), токены —
 *  до неподвижной точки (снятие внешнего токена не должно склеить новый). */
function displayText(text: string, format: MessageTextFormat = 'plain'): string {
  const source = format === 'markdown' ? stripRichTextToPlain(text) : text;
  let out = source.replace(/\s+/g, ' ');
  for (let i = 0; i < 8; i += 1) {
    const next = stripMentionTokens(out);
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function canonicalQuote(
  originalText: string,
  quoteText: string,
  format: MessageTextFormat = 'plain',
): string | null {
  const quote = displayText(quoteText, 'plain');
  if (quote.length === 0) return null;
  return displayText(originalText, format).includes(quote) ? quote : null;
}

/**
 * Снапшот цитаты строит СЕРВЕР в момент отправки (мок-семантика):
 * текст и частичная цитата усекаются до REPLY_SNIPPET_MAX, вложение —
 * только вид (не содержимое). Удалённый/несуществующий оригинал:
 * authorId сохраняется, если оригинал был надгробием (строка жива),
 * null — если оригинала нет; text/quote/attachmentKind затираются.
 * Снапшот заморожен навсегда; deleted-флаг вычисляет маппер по строке.
 * Частичная цитата, которой нет в тексте оригинала, отбрасывается (#346):
 * ответ становится цитатой всего сообщения — легитимный клиент не
 * промахивается, расхождение рендера не ломает отправку.
 */
export function buildReplySnapshot(
  original: ReplyOriginalInput | null,
  quoteText: string | null | undefined,
): ReplySnapshotValue {
  if (!original || original.deleted) {
    return {
      authorId: original?.authorId ?? null,
      text: '',
      quoteText: null,
      attachmentKind: null,
      stickerFileId: null,
      stickerEmoji: null,
      stickerMime: null,
    };
  }
  const format: MessageTextFormat = original.textFormat ?? 'plain';
  // Для markdown-оригинала снимаем разметку до усечения, чтобы в сниппете
  // цитаты не появлялись сырые `**`, `++`, `{c:red}` (#720).
  const previewText =
    format === 'markdown'
      ? Array.from(stripRichTextToPlain(original.text)).slice(0, REPLY_SNIPPET_MAX).join('')
      : truncateMentionText(original.text, REPLY_SNIPPET_MAX);
  return {
    authorId: original.authorId,
    text: previewText,
    quoteText: quoteText ? quoteSnippet(original.text, quoteText, format) : null,
    attachmentKind: original.attachmentKind,
    ...(original.attachmentKind === 'voice'
      ? { voiceDurationMs: original.voiceDurationMs ?? null }
      : {}),
    stickerFileId: original.stickerFileId,
    stickerEmoji: original.stickerEmoji,
    stickerMime: original.stickerMime,
  };
}

function quoteSnippet(
  originalText: string,
  quoteText: string,
  format: MessageTextFormat = 'plain',
): string | null {
  const quote = canonicalQuote(originalText, quoteText, format);
  return quote === null ? null : Array.from(quote).slice(0, REPLY_SNIPPET_MAX).join('');
}
