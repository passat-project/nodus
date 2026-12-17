import { QueryClient } from '@tanstack/react-query';
import { EMPTY_UNREAD_BUCKETS, type ConversationListItem } from '@nodus/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { warmDirectConversationCache } from './conversation-list-invalidation.js';

function makeDirect(
  id: string,
  lastMessage: ConversationListItem['lastMessage'] = null,
  draft: ConversationListItem['draft'] = null,
): ConversationListItem {
  return {
    id,
    type: 'direct',
    title: null,
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft,
    visibility: null,
    description: null,
    systemKey: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: true,
  };
}

describe('warmDirectConversationCache (#1589, #1595)', () => {
  afterEach(() => {
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('пустой direct (0 сообщений и черновика) прогревает карточку и ленту, но не добавляет в списки', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.conversations(), { items: [], nextCursor: null });
    qc.setQueryData(chatKeys.scoped('chats', undefined, false, false), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });

    const conv = makeDirect('conv-new');
    warmDirectConversationCache(qc, conv);

    expect(
      qc.getQueryData<ConversationListItem>(chatKeys.conversationLookup('conv-new'))?.hidden,
    ).toBe(false);
    expect(
      qc
        .getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
        ?.items.map((c) => c.id),
    ).toEqual([]);
    expect(
      qc
        .getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
          chatKeys.scoped('chats', undefined, false, false),
        )
        ?.pages[0]?.items.map((c) => c.id),
    ).toEqual([]);
    expect(qc.getQueryData(chatKeys.messages('conv-new'))).toEqual({ items: [], nextCursor: null });
  });

  it('direct с черновиком появляется в списках сразу', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.conversations(), { items: [], nextCursor: null });
    qc.setQueryData(chatKeys.scoped('chats', undefined, false, false), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });

    warmDirectConversationCache(
      qc,
      makeDirect('conv-draft', null, {
        text: 'черновик',
        revision: 1,
        updatedAt: '2026-12-16T00:00:00.000Z',
      }),
    );

    expect(
      qc
        .getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
        ?.items.map((c) => c.id),
    ).toEqual(['conv-draft']);
    expect(
      qc
        .getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
          chatKeys.scoped('chats', undefined, false, false),
        )
        ?.pages[0]?.items.map((c) => c.id),
    ).toEqual(['conv-draft']);
  });

  it('direct с сообщением попадает в списки и не затирает ленту сообщений', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.conversations(), { items: [], nextCursor: null });
    const conv = makeDirect('conv-existing', {
      id: 'm1',
      seq: 1,
      text: 'Привет',
      kind: 'text',
      authorId: 'u1',
      authorName: 'Анна',
      deletedAt: null,
      createdAt: '2026-12-16T00:00:00.000Z',
    } as unknown as ConversationListItem['lastMessage']);

    warmDirectConversationCache(qc, conv);
    expect(
      qc
        .getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
        ?.items.map((c) => c.id),
    ).toEqual(['conv-existing']);
    expect(qc.getQueryData(chatKeys.messages('conv-existing'))).toBeUndefined();
  });

  it('direct с последним системным или удалённым сообщением в списки не попадает (#1595)', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.conversations(), { items: [], nextCursor: null });
    const systemLast = {
      id: 'm-sys',
      seq: 1,
      kind: 'system',
      text: '',
      deletedAt: null,
      createdAt: '2026-12-16T00:00:00.000Z',
    } as unknown as ConversationListItem['lastMessage'];
    const deletedLast = {
      id: 'm-del',
      seq: 1,
      kind: 'text',
      text: '',
      deletedAt: '2026-12-16T00:00:00.000Z',
      createdAt: '2026-12-16T00:00:00.000Z',
    } as unknown as ConversationListItem['lastMessage'];

    warmDirectConversationCache(qc, makeDirect('conv-sys', systemLast));
    warmDirectConversationCache(qc, makeDirect('conv-del', deletedLast));

    expect(
      qc
        .getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
        ?.items.map((c) => c.id),
    ).toEqual([]);
  });

  it('пустое «Избранное» и системные чаты компании попадают в списки сразу (#1595)', () => {
    const meId = '00000000-0000-4000-8000-0000000000a1';
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: meId, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.conversations(), { items: [], nextCursor: null });

    const notes: ConversationListItem = {
      ...makeDirect('conv-notes'),
      membersCount: 1,
      membersPreview: [{ id: meId, displayName: 'Я', avatarUrl: null }],
    };
    const companyGeneral: ConversationListItem = {
      ...makeDirect('conv-company'),
      systemKey: 'company_general',
    };

    warmDirectConversationCache(qc, notes);
    warmDirectConversationCache(qc, companyGeneral);

    expect(
      qc
        .getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())
        ?.items.map((c) => c.id),
    ).toEqual(['conv-company', 'conv-notes']);
  });
});
