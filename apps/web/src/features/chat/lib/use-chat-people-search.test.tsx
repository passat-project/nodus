// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserListItem } from '@nodus/contracts';

import { useChatPeopleSearch } from './use-chat-people-search.js';

const mockUsers: UserListItem[] = [
  {
    id: 'u-anna',
    displayName: 'Гринюк (Ермакович) Анна',
    avatarUrl: null,
    status: 'active',
    positionName: 'Инженер',
    departmentName: 'Отдел №1',
    email: 'anna@nodus.local',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
  {
    id: 'u-boris',
    displayName: 'Петров Борис',
    avatarUrl: null,
    status: 'active',
    positionName: 'Архитектор',
    departmentName: 'Отдел №2',
    email: 'boris@nodus.local',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
];

vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: ({ enabled }: { enabled: boolean }) => ({
    data: enabled ? { items: mockUsers } : undefined,
  }),
}));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'me-1' } }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useChatPeopleSearch (#1589)', () => {
  it('при быстром сбросе и вводе новой буквы (< 250 мс) не всплывает старый поисковый запрос', () => {
    vi.useFakeTimers();

    const { result, rerender } = renderHook(
      ({ query, searchFocused }: { query: string; searchFocused: boolean }) =>
        useChatPeopleSearch({
          query,
          searchFocused,
          unreadOnly: false,
          peopleEnabled: true,
        }),
      { initialProps: { query: 'Анна', searchFocused: true } },
    );

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.search).toBe('Анна');
    expect(result.current.peopleMatches.map((u) => u.id)).toEqual(['u-anna']);

    // Сброс поиска (Esc/крестик) → затем через 50 мс ввод первой буквы нового поиска «П»
    rerender({ query: '', searchFocused: true });
    expect(result.current.search).toBe('');

    act(() => {
      vi.advanceTimersByTime(50);
    });
    rerender({ query: 'П', searchFocused: true });
    // Не должно всплыть прошлое значение 'Анна'! Держит пустой/алфавитный каталог до 250 мс.
    expect(result.current.search).toBe('');
    expect(result.current.peopleMatches.map((u) => u.id)).toEqual(['u-anna', 'u-boris']);

    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(result.current.search).toBe('П');
    expect(result.current.peopleMatches.map((u) => u.id)).toEqual(['u-boris']);
  });
});
