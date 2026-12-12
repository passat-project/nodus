import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { classifyUnreadBucket, patchConversationLastMessage } from './ws-apply-conversations.js';

describe('WS-кэш для системных сообщений kind=system (#733)', () => {
  it('classifyUnreadBucket возвращает none для kind=system (0 непрочитанных)', () => {
    const bucket = classifyUnreadBucket(
      { type: 'task', muted: false, following: true },
      { urgent: false, kind: 'system', mentionedUserIds: [], replyToId: null, reply: null },
      'u-me',
    );
    expect(bucket).toBe('none');
  });

  it('patchConversationLastMessage не двигает lastActivityAt и не растит unreadCount для kind=system', () => {
    const qc = new QueryClient();
    const conv: ConversationListItem = {
      id: 'c1',
      type: 'task',
      title: null,
      avatarUrl: null,
      myRole: 'member',
      permissions: {
        post: 'member',
        addMembers: 'admin',
        removeMembers: 'admin',
        changeInfo: 'admin',
        manageSettings: 'owner',
      },
      draft: null,
      visibility: null,
      description: null,
      project: null,
      task: null,
      letter: null,
      membersPreview: [],
      membersCount: 2,
      lastMessage: null,
      lastActivityAt: '2026-12-10T10:00:00.000Z',
      unreadCount: 0,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      following: true,
      entityClosed: false,
      myLastReadSeq: 1,
      pinned: false,
      muted: false,
      snoozed: false,
      hidden: false,
    };
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [conv],
      nextCursor: null,
    });

    const sysMsg: ChatMessage = {
      id: 'm2',
      conversationId: 'c1',
      seq: 2,
      clientMessageId: 'sys:e1',
      author: { id: 'u-other', displayName: 'Коллега', avatarUrl: null },
      text: 'Задача просрочена',
      kind: 'system',
      block: { kind: 'system', event: 'task_overdue', systemActor: true },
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
      createdAt: '2026-12-12T12:00:00.000Z',
    };

    patchConversationLastMessage(qc, 'c1', sysMsg, 'u-me');
    const updated = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations())
      ?.items[0];
    expect(updated?.unreadCount).toBe(0);
    expect(updated?.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    expect(updated?.lastActivityAt).toBe('2026-12-10T10:00:00.000Z');
    expect(updated?.lastMessage?.id).toBe('m2');
  });
});
