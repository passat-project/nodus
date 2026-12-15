import type {
  ChatMessage,
  ConversationGalleryPage,
  GalleryDirection,
  GalleryKind,
  GalleryMediaItem,
  GalleryScope,
  MessageAttachment,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import type { VaultDisplayItem } from './vault-list.js';
import type { NotesEntry } from './notes-flow.js';

/**
 * Клиент и мапперы сквозной медиа-галереи чата (#1465): запрос двунаправленного
 * окна `GET /chat/conversations/:id/attachments/gallery` и мгновенная сборка
 * начальных кадров из локальных DTO (сообщение, витрина, «Избранное»), чтобы
 * просмотрщик открывался за 0 мс до ответа сети.
 */

/** Является ли вложение медиакадром просмотрщика (фото или видео, не удалённое администратором). */
export function isGalleryMediaAttachment(attachment: MessageAttachment): boolean {
  if (attachment.purged) return false;
  return (
    attachment.kind === 'image' ||
    attachment.kind === 'video' ||
    (attachment.kind === 'file' && attachment.mime.startsWith('video/'))
  );
}

/** Определяет тип кадра просмотрщика по вложению. */
export function mediaKindOfAttachment(attachment: MessageAttachment): 'image' | 'video' {
  return attachment.kind === 'image' ? 'image' : 'video';
}

/** Параметры серверного запроса двунаправленного окна сквозной галереи. */
export interface FetchGalleryParams {
  conversationId: string;
  kind: GalleryKind;
  scope: GalleryScope;
  threadRootId?: string | null;
  aroundAttachmentId?: string;
  cursor?: string;
  direction?: GalleryDirection;
  limit?: number;
}

/** Запрашивает страницу сквозной медиа-галереи беседы (хронология ASC). */
export function fetchConversationGallery(
  params: FetchGalleryParams,
): Promise<ConversationGalleryPage> {
  const qs = new URLSearchParams({
    kind: params.kind,
    scope: params.scope,
    limit: String(params.limit ?? 30),
  });
  if (params.scope === 'thread' && params.threadRootId) {
    qs.set('threadRootId', params.threadRootId);
  }
  if (params.aroundAttachmentId) {
    qs.set('aroundAttachmentId', params.aroundAttachmentId);
  }
  if (params.cursor) {
    qs.set('cursor', params.cursor);
  }
  if (params.direction) {
    qs.set('direction', params.direction);
  }
  return api<ConversationGalleryPage>(
    `/chat/conversations/${encodeURIComponent(params.conversationId)}/attachments/gallery?${qs.toString()}`,
  );
}

/**
 * Собирает локальные кадры сквозной галереи из одного сообщения чата (мгновенный
 * показ до загрузки серверного окна `around`).
 */
export function galleryItemsFromMessage(message: ChatMessage): GalleryMediaItem[] {
  const items: GalleryMediaItem[] = [];
  for (let i = 0; i < message.attachments.length; i += 1) {
    const attachment = message.attachments[i]!;
    if (!isGalleryMediaAttachment(attachment)) continue;
    items.push({
      id: attachment.id,
      mediaKind: mediaKindOfAttachment(attachment),
      messageId: message.id,
      conversationId: message.conversationId,
      threadRootId: message.threadRootId ?? null,
      seq: message.seq ?? 0,
      sortOrder: i,
      author: message.author,
      createdAt: message.createdAt,
      caption: message.text,
      textFormat: message.textFormat === 'markdown' ? 'markdown' : 'plain',
      attachment,
    });
  }
  return items;
}

/** Собирает кадр галереи из строки витрины (панель «О чате» / «О задаче» → «Фото» / «Видео»). */
export function galleryItemFromVault(
  item: VaultDisplayItem,
  fallbackOrder = 0,
): GalleryMediaItem | null {
  if (item.type !== 'image' && item.type !== 'video') return null;
  return {
    id: item.attachment.id,
    mediaKind: item.type,
    messageId: item.messageId ?? '',
    conversationId: item.conversationId ?? '',
    threadRootId: item.threadRootId,
    seq: 0,
    sortOrder: fallbackOrder,
    author: item.author,
    createdAt: item.createdAt,
    caption: '',
    textFormat: 'plain',
    attachment: item.attachment,
  };
}

/**
 * Собирает хронологические медиакадры из единого потока «Избранного»
 * (`NotesEntry[]`: свои записи + закладки-карточки) с сохранением `threadRootId`
 * исходного треда у каждой закладки (#1465).
 */
export function galleryItemsFromNotesEntries(entries: readonly NotesEntry[]): GalleryMediaItem[] {
  const items: GalleryMediaItem[] = [];
  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]!;
    if (entry.kind === 'note') {
      items.push(...galleryItemsFromMessage(entry.message));
      continue;
    }
    const card = entry.card;
    for (let i = 0; i < card.attachments.length; i += 1) {
      const attachment = card.attachments[i]!;
      if (!isGalleryMediaAttachment(attachment)) continue;
      items.push({
        id: attachment.id,
        mediaKind: mediaKindOfAttachment(attachment),
        messageId: card.messageId,
        conversationId: card.conversationId,
        threadRootId: card.threadRootId ?? null,
        seq: idx + 1,
        sortOrder: i,
        author: card.author,
        createdAt: card.createdAt,
        caption: card.text,
        textFormat: card.textFormat === 'markdown' ? 'markdown' : 'plain',
        attachment,
      });
    }
  }
  return items;
}
