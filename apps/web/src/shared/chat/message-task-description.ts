import { ui } from '@nodus/contracts';

import { chatMessageUrl } from './messenger-nav.js';

/** Лимит описания задачи — тот же, что в схеме создания (`CreateTaskBody`). */
const DESCRIPTION_LIMIT = 5000;

export interface MessageTaskSource {
  id: string;
  conversationId: string;
  threadRootId: string | null;
}

/**
 * Описание задачи, созданной из сообщения чата (#863): шапка «Задача создана
 * на основе сообщения», цитата текста и кликабельная ссылка на само сообщение
 * (открывает беседу, тред и подсвечивает сообщение — deep-link `?message=`).
 * Длинный текст обрезается так, чтобы шапка и ссылка остались целиком:
 * описание уходит в `CreateTaskBody.description` (лимит 5000).
 */
export function messageTaskDescription(
  message: MessageTaskSource,
  text: string,
  conversationType: string | null | undefined,
): string {
  const url = `${window.location.origin}${chatMessageUrl(message.conversationId, message.id, {
    type: conversationType,
    threadRootId: message.threadRootId,
  })}`;
  const header = `${ui.chat.toTaskDescriptionHeader}\n\n`;
  const link = `\n\n${ui.chat.toTaskSourceLink} ${url}`;
  const quote = quoteText(text);
  if (!quote) return `${header.trimEnd()}${link}`;
  const available = DESCRIPTION_LIMIT - header.length - link.length;
  if (available <= 0) return `${header.trimEnd()}${link}`;
  const clipped =
    quote.length > available ? `${quote.slice(0, Math.max(0, available - 1)).trimEnd()}…` : quote;
  return `${header}${clipped}${link}`;
}

/** Цитата как в ответе чата: каждая строка — с «>». */
function quoteText(text: string): string {
  if (!text.trim()) return '';
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
    .trimEnd();
}
