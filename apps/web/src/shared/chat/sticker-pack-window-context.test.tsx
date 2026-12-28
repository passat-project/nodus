// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessageAttachment, StickerPack } from '@nodus/contracts';

import { StickerPackWindow, StickerSendContext } from './sticker-pack-window.js';

const sendStickerSpy = vi.fn();
const useSendStickerSpy = vi.fn<(conversationId: string) => typeof sendStickerSpy>(
  () => sendStickerSpy,
);

const MOCK_PACK: StickerPack = {
  id: 'pack-1',
  title: 'Стройка',
  scope: 'corporate',
  owned: false,
  installed: true,
  stickers: [
    {
      id: 'st-1',
      packId: 'pack-1',
      url: '/sticker.webp',
      mime: 'image/webp',
      size: 1024,
      width: 256,
      height: 256,
      emojis: ['👍'],
    },
  ],
};

vi.mock('./sticker-api.js', () => ({
  useStickerPack: () => ({ data: MOCK_PACK, isLoading: false, isError: false }),
  useInstallStickerPack: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveSticker: () => ({ mutate: vi.fn(), isPending: false }),
  useSendSticker: (conversationId: string) => useSendStickerSpy(conversationId),
  useCanManageStickerPacks: () => false,
}));

const MESSAGE: ChatMessage = {
  id: 'm-1',
  conversationId: 'peer-dm-conv',
  seq: 10,
  clientMessageId: 'cm-1',
  author: { id: 'u-peer', displayName: 'Коллега', avatarUrl: null },
  text: '',
  textFormat: 'plain',
  replyToId: null,
  reply: null,
  threadRootId: 'some-old-thread',
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-27T10:00:00.000Z',
};

const ATTACHMENT: MessageAttachment = {
  id: 'att-1',
  fileId: 'f-1',
  kind: 'sticker',
  name: 'sticker.webp',
  mime: 'image/webp',
  size: 1024,
  url: '/sticker.webp',
  thumbnailUrl: null,
  previewKind: 'image',
  pdfUrl: null,
  width: 256,
  height: 256,
  sticker: {
    packId: 'pack-1',
    packTitle: 'Стройка',
    packScope: 'corporate',
    emojis: ['👍'],
  },
};

/** Unit-тесты целевого чата и запрета отправки стикера в read-only контексте (#1916, W1-10-1). */
describe('StickerPackWindow + StickerSendContext (#1916, W1-10-1)', () => {
  afterEach(cleanup);
  it('в «Избранном» отправляет стикер в текущий чат «Избранное» (с threadRootId=null), а не в чужой message.conversationId', async () => {
    useSendStickerSpy.mockClear();
    sendStickerSpy.mockClear();
    const onOpenChange = vi.fn();

    render(
      <StickerSendContext.Provider
        value={{ conversationId: 'notes-conv', threadRootId: null, canSend: true }}
      >
        <StickerPackWindow
          message={MESSAGE}
          attachment={ATTACHMENT}
          open
          onOpenChange={onOpenChange}
        />
      </StickerSendContext.Provider>,
    );

    expect(useSendStickerSpy).toHaveBeenCalledWith('notes-conv');
    const stickerBtn = screen.getByRole('button', { name: 'Стройка: 👍' });
    expect(stickerBtn.hasAttribute('disabled')).toBe(false);
    // Открываем мини-меню Radix DropdownMenu и кликаем «Отправить в чат» — проверяем threadRootId=null.
    fireEvent.pointerDown(stickerBtn, { button: 0, ctrlKey: false });
    const sendItem = await screen.findByRole('menuitem', { name: /Отправить в чат/i });
    fireEvent.click(sendItem);
    expect(sendStickerSpy).toHaveBeenCalledTimes(1);
    expect(sendStickerSpy).toHaveBeenCalledWith(MOCK_PACK, MOCK_PACK.stickers[0], null);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('в read-only чате или канале без права post отключает отправку стикера из окна пака', () => {
    useSendStickerSpy.mockClear();
    sendStickerSpy.mockClear();

    render(
      <StickerSendContext.Provider
        value={{ conversationId: 'ro-channel', threadRootId: null, canSend: false }}
      >
        <StickerPackWindow message={MESSAGE} attachment={ATTACHMENT} open onOpenChange={vi.fn()} />
      </StickerSendContext.Provider>,
    );

    expect(useSendStickerSpy).toHaveBeenCalledWith('ro-channel');
    const stickerBtn = screen.getByRole('button', { name: 'Стройка: 👍' });
    expect(stickerBtn.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText('Отправить в чат')).toBeNull();
  });
});
