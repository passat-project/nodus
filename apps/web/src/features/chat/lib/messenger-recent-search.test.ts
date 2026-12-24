// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, UserListItem } from '@nodus/contracts';

import {
  clearMessengerRecentSearch,
  loadMessengerRecentSearch,
  pushMessengerRecentSearch,
  recentConversationSearchEntry,
  recentUserSearchEntry,
  type MessengerRecentSearchEntry,
} from './messenger-recent-search.js';

/** Недавний поиск мессенджера (#1827): персональная история в localStorage. */

const key = (userId: string) => `nodus-messenger-recent-search-v1:${userId}`;

function userEntry(id: string, title = `Иван ${id}`): MessengerRecentSearchEntry {
  return {
    kind: 'user',
    id,
    title,
    positionName: 'Инженер',
    departmentName: 'Отдел ГИП',
    avatarUrl: null,
  };
}

function conversationEntry(id: string, title = `Чат ${id}`): MessengerRecentSearchEntry {
  return {
    kind: 'conversation',
    id,
    title,
    subtitle: 'Групповой чат · 3 участника',
    conversationType: 'group',
    avatarUrl: null,
  };
}

const person = (overrides: Partial<UserListItem> = {}): UserListItem =>
  ({
    id: 'u-1',
    displayName: 'Иван Петров',
    avatarUrl: '/avatar.png',
    status: 'active',
    positionName: 'Ведущий инженер',
    departmentName: 'Отдел ГИП',
    ...overrides,
  }) as UserListItem;

const groupConversation = {
  id: 'c-1',
  type: 'group',
  title: 'Общий чат',
  avatarUrl: null,
  systemKey: null,
  task: null,
  letter: null,
  project: null,
  node: null,
  membersPreview: [],
  membersCount: 5,
} as unknown as ConversationListItem;

describe('messenger-recent-search (#1827)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('история персональная: ключ по userId, чужой сотрудник не видит записи', () => {
    pushMessengerRecentSearch('user-a', userEntry('u-1'));
    expect(loadMessengerRecentSearch('user-a')).toHaveLength(1);
    expect(loadMessengerRecentSearch('user-b')).toEqual([]);
    expect(loadMessengerRecentSearch(null)).toEqual([]);
  });

  it('новые записи сверху, дубликаты схлопываются и поднимаются наверх', () => {
    pushMessengerRecentSearch('user-a', userEntry('u-1'));
    pushMessengerRecentSearch('user-a', conversationEntry('c-1'));
    const next = pushMessengerRecentSearch('user-a', userEntry('u-1', 'Иван Петров'));
    expect(next.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      'user:u-1',
      'conversation:c-1',
    ]);
    expect(next[0]?.title).toBe('Иван Петров');
  });

  it('лимит 10 записей, старые вытесняются', () => {
    for (let index = 0; index < 12; index += 1) {
      pushMessengerRecentSearch('user-a', userEntry(`u-${index}`));
    }
    const list = loadMessengerRecentSearch('user-a');
    expect(list).toHaveLength(10);
    expect(list[0]?.id).toBe('u-11');
    expect(list.at(-1)?.id).toBe('u-2');
  });

  it('очистка убирает только свой список', () => {
    pushMessengerRecentSearch('user-a', userEntry('u-1'));
    pushMessengerRecentSearch('user-b', userEntry('u-2'));
    clearMessengerRecentSearch('user-a');
    expect(loadMessengerRecentSearch('user-a')).toEqual([]);
    expect(loadMessengerRecentSearch('user-b')).toHaveLength(1);
  });

  it('битый JSON и невалидные записи отбрасываются, валидные остаются', () => {
    localStorage.setItem(key('user-a'), '{не json');
    expect(loadMessengerRecentSearch('user-a')).toEqual([]);
    localStorage.setItem(
      key('user-a'),
      JSON.stringify([
        { kind: 'unknown', id: 'x' },
        {
          kind: 'conversation',
          id: 'c-bad-type',
          title: 'Битый тип',
          subtitle: 'sub',
          conversationType: 'not_a_type',
        },
        {
          kind: 'user',
          id: 'u-bad-avatar',
          title: 'Битый аватар',
          avatarUrl: 123,
        },
        null,
        { kind: 'user', id: 'u-1', title: 'Анна' },
      ]),
    );
    const list = loadMessengerRecentSearch('user-a');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'user', id: 'u-1', title: 'Анна', positionName: null });
  });

  it('заблокированный localStorage не роняет чтение, запись и очистку', () => {
    const blocked = () => {
      throw new DOMException('Storage disabled', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    expect(loadMessengerRecentSearch('user-a')).toEqual([]);
    expect(pushMessengerRecentSearch('user-a', userEntry('u-1'))).toHaveLength(1);
    expect(() => clearMessengerRecentSearch('user-a')).not.toThrow();
  });

  it('снепшоты сотрудника и беседы содержат всё для строки истории', () => {
    expect(recentUserSearchEntry(person())).toEqual({
      kind: 'user',
      id: 'u-1',
      title: 'Иван Петров',
      positionName: 'Ведущий инженер',
      departmentName: 'Отдел ГИП',
      avatarUrl: '/avatar.png',
    });
    expect(recentConversationSearchEntry(groupConversation, 'me')).toMatchObject({
      kind: 'conversation',
      id: 'c-1',
      title: 'Общий чат',
      conversationType: 'group',
      avatarUrl: null,
    });
    expect(recentConversationSearchEntry(groupConversation, 'me').subtitle).toContain('5');
  });
});
