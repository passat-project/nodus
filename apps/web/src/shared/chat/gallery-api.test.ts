import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, FavoriteCard, MessageAttachment, VaultItem } from '@nodus/contracts';

import {
  fetchConversationGallery,
  galleryItemFromVault,
  galleryItemsFromFavorites,
  galleryItemsFromMessage,
  isGalleryMediaAttachment,
  mediaKindOfAttachment,
} from './gallery-api.js';
import { mergeUniqueGalleryItems } from './use-chat-gallery.js';

const apiMock = vi.fn();
vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

function makeAttachment(overrides: Partial<MessageAttachment> = {}): MessageAttachment {
  return {
    id: 'att-1',
    fileId: 'file-1',
    name: 'pic.jpg',
    size: 1000,
    mime: 'image/jpeg',
    kind: 'image',
    url: '/api/v1/files/1',
    thumbnailUrl: '/api/v1/files/1-t',
    previewKind: 'image',
    pdfUrl: null,
    width: 800,
    height: 600,
    durationMs: null,
    ...overrides,
  };
}

describe('gallery-api и mergeUniqueGalleryItems (#1465)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('классифицирует фото, видео и видеофайлы, отсекая документы, голосовые и стикеры', () => {
    expect(isGalleryMediaAttachment(makeAttachment({ kind: 'image' }))).toBe(true);
    expect(isGalleryMediaAttachment(makeAttachment({ kind: 'video', mime: 'video/mp4' }))).toBe(
      true,
    );
    expect(isGalleryMediaAttachment(makeAttachment({ kind: 'file', mime: 'video/webm' }))).toBe(
      true,
    );
    expect(
      isGalleryMediaAttachment(makeAttachment({ kind: 'file', mime: 'application/pdf' })),
    ).toBe(false);
    expect(isGalleryMediaAttachment(makeAttachment({ kind: 'voice', mime: 'audio/ogg' }))).toBe(
      false,
    );
    expect(isGalleryMediaAttachment(makeAttachment({ kind: 'sticker', mime: 'image/webp' }))).toBe(
      false,
    );

    expect(mediaKindOfAttachment(makeAttachment({ kind: 'image' }))).toBe('image');
    expect(mediaKindOfAttachment(makeAttachment({ kind: 'file', mime: 'video/mp4' }))).toBe(
      'video',
    );
  });

  it('собирает URL запроса с kind/scope/threadRootId/aroundAttachmentId/cursor/direction', async () => {
    apiMock.mockResolvedValueOnce({ items: [] });
    await fetchConversationGallery({
      conversationId: 'conv-1',
      kind: 'media',
      scope: 'thread',
      threadRootId: 'root-1',
      aroundAttachmentId: 'att-5',
      limit: 25,
    });
    expect(apiMock).toHaveBeenCalledWith(
      '/chat/conversations/conv-1/attachments/gallery?kind=media&scope=thread&limit=25&threadRootId=root-1&aroundAttachmentId=att-5',
    );

    apiMock.mockResolvedValueOnce({ items: [] });
    await fetchConversationGallery({
      conversationId: 'conv-1',
      kind: 'video',
      scope: 'root',
      cursor: 'abc',
      direction: 'older',
    });
    expect(apiMock).toHaveBeenCalledWith(
      '/chat/conversations/conv-1/attachments/gallery?kind=video&scope=root&limit=30&cursor=abc&direction=older',
    );
  });

  it('маппит ChatMessage, VaultItem и FavoriteCard в хронологические GalleryMediaItem', () => {
    const msg = {
      id: 'msg-1',
      conversationId: 'conv-1',
      threadRootId: null,
      seq: 12,
      author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
      createdAt: '2026-12-12T10:00:00.000Z',
      text: 'Снимок',
      textFormat: 'markdown',
      attachments: [
        makeAttachment({ id: 'a1', kind: 'image' }),
        makeAttachment({ id: 'a2', kind: 'file', mime: 'application/pdf' }),
        makeAttachment({ id: 'a3', kind: 'video', mime: 'video/mp4' }),
      ],
    } as unknown as ChatMessage;

    const fromMsg = galleryItemsFromMessage(msg);
    expect(fromMsg.map((i) => [i.id, i.mediaKind, i.sortOrder])).toEqual([
      ['a1', 'image', 0],
      ['a3', 'video', 2],
    ]);

    const vaultDoc = {
      type: 'document',
      attachment: makeAttachment({ kind: 'file' }),
    } as unknown as VaultItem;
    expect(galleryItemFromVault(vaultDoc)).toBeNull();

    const vaultImg = {
      type: 'image',
      messageId: 'm2',
      conversationId: 'c2',
      threadRootId: null,
      author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
      createdAt: '2026-12-12T10:00:00.000Z',
      attachment: makeAttachment({ id: 'v1' }),
    } as unknown as VaultItem;
    expect(galleryItemFromVault(vaultImg, 3)?.id).toBe('v1');

    const newerCard = {
      messageId: 'm-new',
      conversationId: 'c1',
      threadRootId: null,
      author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
      createdAt: '2026-12-12T12:00:00.000Z',
      text: 'Новое',
      textFormat: 'plain',
      attachments: [makeAttachment({ id: 'fav-new' })],
    } as unknown as FavoriteCard;
    const olderCard = {
      ...newerCard,
      messageId: 'm-old',
      createdAt: '2026-12-12T08:00:00.000Z',
      text: 'Старое',
      attachments: [makeAttachment({ id: 'fav-old' })],
    } as unknown as FavoriteCard;

    // FavoriteCard идут свежими сверху → galleryItemsFromFavorites разворачивает в ASC.
    expect(galleryItemsFromFavorites([newerCard, olderCard]).map((i) => i.id)).toEqual([
      'fav-old',
      'fav-new',
    ]);
  });

  it('mergeUniqueGalleryItems дедуплицирует при prepend/append/replace', () => {
    const a = { id: 'a' } as never;
    const b = { id: 'b' } as never;
    const c = { id: 'c' } as never;
    expect(mergeUniqueGalleryItems([b], [a, b], 'prepend')).toEqual([a, b]);
    expect(mergeUniqueGalleryItems([a, b], [b, c], 'append')).toEqual([a, b, c]);
    expect(mergeUniqueGalleryItems([a], [b, c, b], 'replace')).toEqual([b, c]);
  });
});
