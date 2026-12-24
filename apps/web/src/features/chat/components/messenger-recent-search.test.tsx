// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ConversationListItem, type UserListItem } from '@nodus/contracts';

vi.mock('../../../shared/ui/person-avatar.js', () => ({
  PersonAvatar: ({ name }: { name: string }) => <span data-avatar={name} />,
}));

import type { MessengerRecentSearchEntry } from '../lib/messenger-recent-search.js';
import { MessengerRecentSearch } from './messenger-recent-search.js';

/** Секция «Недавний поиск» мессенджера (#1827). */

const userEntry: MessengerRecentSearchEntry = {
  kind: 'user',
  id: 'u-1',
  title: 'Гринюк (Ермакович) Анна Сергеевна',
  positionName: 'Инженер',
  departmentName: 'Отдел ГИП',
  avatarUrl: null,
};

const conversationEntry: MessengerRecentSearchEntry = {
  kind: 'conversation',
  id: 'c-1',
  title: 'Общий чат',
  subtitle: 'Групповой чат · 5 участников',
  conversationType: 'group',
  avatarUrl: null,
};

const livePerson = {
  id: 'u-1',
  displayName: 'Гринюк (Ермакович) Анна Сергеевна',
  avatarUrl: null,
  status: 'active',
  positionName: 'Ведущий инженер',
  departmentName: 'Отдел ГИП',
} as UserListItem;

const liveConversation = {
  id: 'c-1',
  type: 'group',
  title: 'Общий чат (живой)',
  avatarUrl: null,
  systemKey: null,
  task: null,
  letter: null,
  project: null,
  node: null,
  membersPreview: [],
  membersCount: 5,
} as unknown as ConversationListItem;

afterEach(cleanup);

describe('MessengerRecentSearch (#1827)', () => {
  it('пустая история не рендерит секцию', () => {
    const { container } = render(
      <MessengerRecentSearch entries={[]} onPickUser={vi.fn()} onPickConversation={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
  });

  it('показывает сотрудника и беседу, клики открывают и очищают историю', () => {
    const onPickUser = vi.fn();
    const onPickConversation = vi.fn();
    const onClear = vi.fn();
    render(
      <MessengerRecentSearch
        entries={[conversationEntry, userEntry]}
        onPickUser={onPickUser}
        onPickConversation={onPickConversation}
        onClear={onClear}
      />,
    );

    expect(screen.getByText(ui.chat.recentSearchTitle)).not.toBeNull();
    expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
    expect(screen.getByText('Инженер')).not.toBeNull();
    expect(screen.getByText('Отдел ГИП')).not.toBeNull();
    expect(screen.getByText('Общий чат')).not.toBeNull();
    expect(screen.getByText('Групповой чат · 5 участников')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Гринюк \(Ермакович\) Анна/ }));
    expect(onPickUser).toHaveBeenCalledWith('u-1');

    fireEvent.click(screen.getByRole('button', { name: /Общий чат/ }));
    expect(onPickConversation).toHaveBeenCalledWith(conversationEntry);

    fireEvent.click(screen.getByRole('button', { name: ui.chat.recentSearchClear }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('подтягивает живые данные сотрудника и беседы вместо снапшота', () => {
    render(
      <MessengerRecentSearch
        entries={[userEntry, conversationEntry]}
        people={[livePerson]}
        conversations={[liveConversation]}
        onPickUser={vi.fn()}
        onPickConversation={vi.fn()}
      />,
    );
    expect(screen.getByText('Ведущий инженер')).not.toBeNull();
    expect(screen.getByText('Общий чат (живой)')).not.toBeNull();
  });
});
