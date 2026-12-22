import { describe, expect, it } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, type ConversationListItem } from '@nodus/contracts';

import { sortByActivity } from './conversations.js';
import {
  canPostFeed,
  conversationSubtitle,
  isDeactivatedDirect,
} from '../../../shared/chat/conversations.js';

function conv(
  id: string,
  at: string | null,
  pinned = false,
  lastActivityAt: string | null = null,
): ConversationListItem {
  return {
    id,
    type: 'direct',
    title: id,
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 1,
    lastMessage: at
      ? {
          id: `m-${id}`,
          conversationId: id,
          seq: 1,
          clientMessageId: `m-${id}`,
          author: { id: 'u', displayName: 'U', avatarUrl: null },
          text: 'x',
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
          createdAt: at,
        }
      : null,
    lastActivityAt,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned,
    muted: false,
    snoozed: false,
  };
}

describe('sortByActivity — единый список бесед', () => {
  it('свежие сверху, без сообщений — в конце', () => {
    const sorted = sortByActivity([
      conv('a', '2026-09-01T10:00:00Z'),
      conv('b', null),
      conv('c', '2026-09-02T10:00:00Z'),
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['c', 'a', 'b']);
  });

  it('lastActivityAt бьёт превью (#215): звезда поднимает «Избранное» наверх', () => {
    // Фидбек приёмки: превью-сообщение «Избранного» — старая запись, свежая
    // звезда живёт только в lastActivityAt (сервер: GREATEST(last_message_at,
    // последняя закладка)) — сортировка идёт по нему, фолбэк — превью.
    const sorted = sortByActivity([
      conv('chat', '2026-10-04T12:00:00Z'),
      conv('notes', '2026-09-01T10:00:00Z', false, '2026-10-04T15:00:00Z'),
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['notes', 'chat']);
  });

  it('закреплённые — всегда сверху, между собой по активности', () => {
    const sorted = sortByActivity([
      conv('fresh', '2026-09-05T10:00:00Z'),
      conv('pin-old', '2026-09-01T10:00:00Z', true),
      conv('pin-new', '2026-09-03T10:00:00Z', true),
      conv('plain', '2026-09-04T10:00:00Z'),
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['pin-new', 'pin-old', 'fresh', 'plain']);
  });

  it('закреплённая без сообщений выше обычной со сообщениями', () => {
    const sorted = sortByActivity([
      conv('plain', '2026-09-04T10:00:00Z'),
      conv('pin-empty', null, true),
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['pin-empty', 'plain']);
  });

  it('черновики — сразу за закреплёнными, выше остальных (канон #91)', () => {
    const sorted = sortByActivity(
      [
        conv('fresh', '2026-09-05T10:00:00Z'),
        conv('draft-old', '2026-09-01T10:00:00Z'),
        conv('pin', '2026-09-02T10:00:00Z', true),
        conv('draft-empty', null),
      ],
      (id) => id === 'draft-old' || id === 'draft-empty',
    );
    expect(sorted.map((c) => c.id)).toEqual(['pin', 'draft-old', 'draft-empty', 'fresh']);
  });
});

describe('canPostFeed (матрица прав канала)', () => {
  const mk = (
    myRole: 'owner' | 'admin' | 'member',
    post: 'owner' | 'admin' | 'member',
  ): ConversationListItem => ({
    ...conv('c1', null),
    type: 'project_channel',
    myRole,
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post,
      manageSettings: 'owner',
    },
  });

  it('post=member — пишут все роли', () => {
    expect(canPostFeed(mk('member', 'member'))).toBe(true);
    expect(canPostFeed(mk('owner', 'member'))).toBe(true);
  });
  it('post=admin — member не публикует, admin/owner публикуют', () => {
    expect(canPostFeed(mk('member', 'admin'))).toBe(false);
    expect(canPostFeed(mk('admin', 'admin'))).toBe(true);
    expect(canPostFeed(mk('owner', 'admin'))).toBe(true);
  });
  it('post=owner — только владелец', () => {
    expect(canPostFeed(mk('admin', 'owner'))).toBe(false);
    expect(canPostFeed(mk('owner', 'owner'))).toBe(true);
  });
});

describe('уволенные сотрудники в чатах (#1686)', () => {
  it('conversationSubtitle для группы использует membersCount, а не membersPreview.length', () => {
    const group: ConversationListItem = {
      ...conv('g1', null),
      type: 'group',
      membersCount: 5,
      membersPreview: [{ id: 'u-1', displayName: 'А', avatarUrl: null }],
    };
    expect(conversationSubtitle(group)).toContain('5 участник');
  });

  it('isDeactivatedDirect и canPostFeed блокируют отправку в direct с уволенным', () => {
    const directFired: ConversationListItem = {
      ...conv('d1', null),
      type: 'direct',
      membersCount: 2,
      membersPreview: [
        { id: 'u-fired', displayName: 'Бывший', avatarUrl: null, status: 'deactivated' },
      ],
    };
    expect(isDeactivatedDirect(directFired, 'me')).toBe(true);
    expect(canPostFeed(directFired, 'me')).toBe(false);
  });
});
