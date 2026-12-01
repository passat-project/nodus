// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(async () => ({ items: [], nextCursor: null, lastSeq: 0 })),
}));

import { MessageMenu } from './message-menu.js';
import { useChatDrafts } from './chat-drafts.js';

/** #1139: цитата в ленте канала не создаёт пост ленты — она уходит в тред
 *  поста: черновик в `thread:<root>`, открытие окна — через onOpenThread. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const msg = (): ChatMessage => ({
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
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-01T09:00:00Z',
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useChatDrafts.setState({ drafts: {} });
});

describe('MessageMenu: цитата в канале уходит в тред (#1139)', () => {
  it('пункт цитаты кладёт черновик в thread-scope и открывает тред поста', async () => {
    const onOpenThread = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <MessageMenu
          message={msg()}
          mine={false}
          conversationId="conv-1"
          scope="feed:conv-1"
          replyMode="thread"
          onOpenThread={onOpenThread}
        >
          <span data-slot="bubble-content">
            <span data-slot="message-text">текст сообщения</span>
          </span>
        </MessageMenu>
      </QueryClientProvider>,
    );

    const text = screen.getByText('текст сообщения');
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    fireEvent.contextMenu(text, { button: 2, clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: ui.chat.quoteFragment }));

    await waitFor(() => expect(onOpenThread).toHaveBeenCalledWith('m1'));
    const draft = useChatDrafts.getState().drafts['thread:m1'];
    expect(draft?.reply?.quoteText).toContain('текст сообщения');
    expect(draft?.reply?.inThread).toBe('m1');
    expect(useChatDrafts.getState().drafts['feed:conv-1']).toBeUndefined();
  });
});
