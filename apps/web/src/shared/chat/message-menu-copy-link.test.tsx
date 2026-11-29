// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(async () => ({ items: [], nextCursor: null, lastSeq: 0 })),
}));

import { MessageMenu } from './message-menu.js';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const message: ChatMessage = {
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'me', displayName: 'Я', avatarUrl: null },
  text: 'текст сообщения',
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  readAt: '2026-09-25T10:00:00.000Z',
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-09-25T09:00:00.000Z',
};

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe('MessageMenu: «Копировать ссылку» (#863)', () => {
  it('копирует абсолютный адрес сообщения с ?message=', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MessageMenu message={message} mine conversationId="conv-1" scope="conversation:conv-1">
          <span data-slot="bubble-content">пузырь</span>
        </MessageMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('пузырь'), {
      button: 2,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.menu.copyLink }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/chat/conv-1?message=m1`),
    );
  });
});
