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
    expect(buildSubtitle(conv, ME, { typingName: null, peerStatus: 'online' })).toBe(
      ui.common.online,
    );
    expect(buildSubtitle(conv, ME, { typingName: null, peerStatus: 'away' })).toBe(ui.chat.away);
    expect(buildSubtitle(conv, ME, { typingName: null, peerStatus: 'offline' })).toBe(
      ui.chat.offline,
    );
    expect(buildSubtitle(conv, ME, { typingName: 'Коллега', peerStatus: 'away' })).toBe(
      ui.chat.typing,
    );
  });

  it('useConversationSubtitle читает статус из presence-store', () => {
    const conv = makeDirect();
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.chat.offline);

    usePresenceStore.getState().setStatus(PEER, 'away');
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.chat.away);

    usePresenceStore.getState().setStatus(PEER, 'online');
    expect(renderHook(() => useConversationSubtitle(conv)).result.current).toBe(ui.common.online);
  });
});
