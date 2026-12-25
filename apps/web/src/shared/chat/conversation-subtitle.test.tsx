// @vitest-environment jsdom
import { EMPTY_UNREAD_BUCKETS, ui, type ConversationListItem } from '@nodus/contracts';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { usePresenceStore } from '../socket/presence-store.js';
import { useTypingStore } from '../socket/typing-store.js';
import { buildSubtitle, useConversationSubtitle } from './conversation-subtitle.js';

const ME = '00000000-0000-4000-8000-000000000001';
const PEER = '00000000-0000-4000-8000-000000000002';

/** Собирает валидную контрактную фикстуру direct-беседы для тестов подзаголовка. */
function makeDirect(peerId: string = PEER): ConversationListItem {
  return {
    id: '00000000-0000-4000-8000-000000000010',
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
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview:
      peerId === ME
        ? [{ id: ME, displayName: 'Я Сам', avatarUrl: null }]
        : [
            { id: ME, displayName: 'Я Сам', avatarUrl: null },
            { id: peerId, displayName: 'Коллега Тестов', avatarUrl: null },
          ],
    membersCount: peerId === ME ? 1 : 2,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  };
}

function makeGroup(...memberIds: string[]): ConversationListItem {
  const base = makeDirect();
  const members = [
    { id: ME, displayName: 'Я Сам', avatarUrl: null },
    { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
    { id: 'u2', displayName: 'Петров Пётр Петрович', avatarUrl: null },
    { id: 'u3', displayName: 'Сидоров Сидор Сидорович', avatarUrl: null },
  ].filter((m) => m.id === ME || memberIds.includes(m.id));
  return {
    ...base,
    type: 'group',
    title: 'Группа',
    membersPreview: members,
    membersCount: members.length,
  };
}

describe('conversation-subtitle: presence online/away/offline (#772)', () => {
  beforeEach(() => {
    usePresenceStore.getState().reset();
    useTypingStore.getState().reset();
    useAuthStore.setState({
      user: {
        id: ME,
        email: 'me@nodus.by',
        displayName: 'Я Сам',
        permissions: [],
      },
    });
  });

  it('buildSubtitle возвращает «онлайн», «отошёл», «не в сети» и приоритет «печатает…»', () => {
    const conv = makeDirect();
    expect(buildSubtitle(conv, ME, { typingLabel: null, peerStatus: 'online' })).toBe(
      ui.common.online,
    );
    expect(buildSubtitle(conv, ME, { typingLabel: null, peerStatus: 'away' })).toBe(ui.chat.away);
    expect(buildSubtitle(conv, ME, { typingLabel: null, peerStatus: 'offline' })).toBe(
      ui.chat.offline,
    );
    expect(
      buildSubtitle(conv, ME, {
        typingLabel: `Коллега ${ui.chat.typing}`,
        peerStatus: 'away',
      }),
    ).toBe(`Коллега ${ui.chat.typing}`);
  });

  it('useConversationSubtitle читает статус из presence-store', () => {
    const conv = makeDirect();
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.chat.offline);

    usePresenceStore.getState().setStatus(PEER, 'away');
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.chat.away);

    usePresenceStore.getState().setStatus(PEER, 'online');
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.common.online);
  });

  it('useConversationSubtitle показывает нескольких печатающих без чередования (#1838)', () => {
    const conv = makeGroup('u1', 'u2', 'u3');
    useTypingStore.setState({
      entries: { [conv.id]: { u1: Date.now() + 10_000, u2: Date.now() + 10_000 } },
    });
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(
      `Иванов Иван ${ui.chat.andConjunction} Петров Пётр ${ui.chat.typingMany}`,
    );

    useTypingStore.setState({
      entries: {
        [conv.id]: {
          u1: Date.now() + 10_000,
          u2: Date.now() + 10_000,
          u3: Date.now() + 10_000,
        },
      },
    });
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(
      `3 ${ui.chat.typingMany}`,
    );
  });
});
