import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { useChatDrafts } from './chat-drafts.js';
import { quoteIntoThreadScope } from './quote-thread.js';

/** #1139: цитата в канале кладётся в черновик треда, а не ленты. */
const message = (overrides: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id: 'post-1',
    conversationId: 'conv-1',
    seq: 5,
    clientMessageId: 'post-1',
    author: { id: 'u-1', displayName: 'Автор', avatarUrl: null },
    text: 'Пост канала',
    replyToId: null,
    reply: null,
    threadRootId: null,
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
    createdAt: '2026-12-01T09:00:00Z',
    ...overrides,
  }) as ChatMessage;

afterEach(() => useChatDrafts.setState({ drafts: {} }));

describe('quoteIntoThreadScope (#1139)', () => {
  it('пост ленты — корень треда он сам', () => {
    const address = quoteIntoThreadScope(message(), 'фрагмент');

    expect(address).toEqual({ threadRootId: 'post-1', scope: 'thread:post-1' });
    const draft = useChatDrafts.getState().drafts['thread:post-1'];
    expect(draft?.reply).toMatchObject({
      messageId: 'post-1',
      quoteText: 'фрагмент',
      inThread: 'post-1',
    });
    expect(useChatDrafts.getState().drafts['conversation:conv-1']).toBeUndefined();
  });

  it('ответ треда — корень его threadRootId', () => {
    const address = quoteIntoThreadScope(
      message({ id: 'reply-9', threadRootId: 'root-1', seq: 9 }),
      'кусок',
    );

    expect(address).toEqual({ threadRootId: 'root-1', scope: 'thread:root-1' });
    expect(useChatDrafts.getState().drafts['thread:root-1']?.reply).toMatchObject({
      messageId: 'reply-9',
      inThread: 'root-1',
      quoteText: 'кусок',
    });
  });
});
