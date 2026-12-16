import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatMessage,
  type ConversationListItem,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { applySentMessage } from './ws-apply.js';

const CONV = 'conv-company-general';

const sysMsg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: CONV,
  seq: 1,
  clientMessageId: 'sys-1',
  author: {
    id: '00000000-0000-4000-8000-000000000000',
    displayName: 'Система',
    avatarUrl: null,
  },
  text: 'В команде новый сотрудник: Анна',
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
  createdAt: '2026-09-25T10:00:00Z',
  ...overrides,
});

describe('applySentMessage: тихий системный лог company_member_joined (#1590)', () => {
  it('поднимает quiet = 1 в кэше списка бесед без смены lastActivityAt', () => {
    useAuthStore.setState({ user: { id: 'me-1', displayName: 'Я', avatarUrl: null } } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const conv: ConversationListItem = {
      id: CONV,
      type: 'group',
      systemKey: 'company_general',
      title: 'Общий чат',
      description: null,
      visibility: 'open',
      avatarUrl: null,
      permissions: {
        changeInfo: 'admin',
        addMembers: 'admin',
        removeMembers: 'admin',
        post: 'member',
        manageSettings: 'owner',
      },
      myRole: 'member',
      membersCount: 10,
      membersPreview: [],
      myLastReadSeq: 1,
      lastMessage: sysMsg({
        id: 'm1',
        seq: 1,
        author: { id: 'u-1', displayName: 'Коллега', avatarUrl: null },
        text: 'Обычный текст',
      }),
      lastActivityAt: '2026-09-25T10:00:00Z',
      unreadCount: 0,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      pinned: false,
      muted: false,
      snoozed: false,
      hidden: false,
      following: true,
      draft: null,
      readOnly: false,
      entityClosed: false,
      project: null,
      node: null,
      task: null,
      letter: null,
    };
    client.setQueryData(chatKeys.conversations(), { items: [conv], nextCursor: null });

    applySentMessage(client, {
      conversationId: CONV,
      threadRootId: null,
      message: sysMsg({
        id: 'm2',
        seq: 2,
        kind: 'system',
        block: { kind: 'system', event: 'company_member_joined', userName: 'Анна' },
        createdAt: '2026-09-26T10:00:00Z',
      }),
    });

    const updated = client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
      ?.items[0];
    expect(updated?.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 1 });
    expect(updated?.unreadCount).toBe(1);
    expect(updated?.lastActivityAt).toBe('2026-09-25T10:00:00Z');
  });
});
