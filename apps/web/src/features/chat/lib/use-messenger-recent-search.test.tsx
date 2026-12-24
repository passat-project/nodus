// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationListItem, UserListItem } from '@nodus/contracts';

import { loadMessengerRecentSearch } from './messenger-recent-search.js';
import { useMessengerRecentSearch } from './use-messenger-recent-search.js';

/** Хук персональной истории «Недавний поиск» (#1827). */

const person = {
  id: 'u-1',
  displayName: 'Иван Петров',
  avatarUrl: null,
  status: 'active',
  positionName: 'Инженер',
  departmentName: 'Отдел ГИП',
} as UserListItem;

const conversation = {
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

describe('useMessengerRecentSearch (#1827)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('запоминает сотрудника и беседу, очищает историю', () => {
    const { result } = renderHook(() => useMessengerRecentSearch('user-a'));
    expect(result.current.entries).toEqual([]);

    act(() => result.current.rememberUser(person));
    act(() => result.current.rememberConversation(conversation));
    expect(result.current.entries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      'conversation:c-1',
      'user:u-1',
    ]);
    expect(loadMessengerRecentSearch('user-a')).toHaveLength(2);

    act(() => result.current.clear());
    expect(result.current.entries).toEqual([]);
    expect(loadMessengerRecentSearch('user-a')).toEqual([]);
  });

  it('при смене пользователя подхватывает его историю', () => {
    const first = renderHook(({ userId }) => useMessengerRecentSearch(userId), {
      initialProps: { userId: 'user-a' as string | null },
    });
    act(() => first.result.current.rememberUser(person));
    expect(first.result.current.entries).toHaveLength(1);

    first.rerender({ userId: 'user-b' });
    expect(first.result.current.entries).toEqual([]);

    first.rerender({ userId: 'user-a' });
    expect(first.result.current.entries).toHaveLength(1);
  });
});
