// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ConversationListItem } from '@nodus/contracts';

import { MobileMessengerLists } from './mobile-messenger-lists.js';

const scopedMock = vi.fn((scope: string) => ({
  data: {
    pages: [
      {
        items: [
          {
            id: `conv-${scope}`,
            type: scope === 'entities' ? 'task' : 'direct',
            title: scope === 'entities' ? 'Чат задачи #1' : 'Иван Петров',
          } as unknown as ConversationListItem,
        ],
      },
    ],
  },
  isLoading: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
}));

vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useScopedConversations: (scope: string) => scopedMock(scope),
}));

vi.mock('./conversation-list.js', () => ({
  ConversationList: ({
    conversations,
    onSelect,
  }: {
    conversations: ConversationListItem[];
    onSelect: (c: ConversationListItem) => void;
  }) => (
    <div>
      {conversations.map((c) => (
        <button key={c.id} type="button" onClick={() => onSelect(c)}>
          {c.title}
        </button>
      ))}
    </div>
  ),
}));

describe('MobileMessengerLists', () => {
  afterEach(() => {
    cleanup();
    scopedMock.mockClear();
  });

  it('рендерит обе вкладки в MobileTabPager, прогревает соседний скоуп и переключает вкладки', () => {
    const onTabChange = vi.fn();
    const onSelect = vi.fn();
    const { rerender } = render(
      <MobileMessengerLists
        tab="chats"
        chatsUnread={2}
        entitiesUnread={3}
        onTabChange={onTabChange}
        onSelect={onSelect}
      />,
    );

    // Прогрет и текущий скоуп `all`, и соседний `entities`.
    expect(scopedMock).toHaveBeenCalledWith('all');
    expect(scopedMock).toHaveBeenCalledWith('entities');

    // Вкладка «Все» показывает сумму непрочитанных (2 + 3 = 5), «Задачи и письма» — 3.
    const tabs = screen.getAllByRole('tab');
    expect(tabs[0]?.textContent).toContain('5');
    expect(tabs[1]?.textContent).toContain('3');

    fireEvent.click(screen.getByRole('button', { name: 'Иван Петров' }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'conv-all' }));

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.chat.work) }));
    expect(onTabChange).toHaveBeenCalledWith('tasks');

    rerender(
      <MobileMessengerLists
        tab="tasks"
        chatsUnread={2}
        entitiesUnread={3}
        onTabChange={onTabChange}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByRole('button', { name: 'Чат задачи #1' })).toBeTruthy();
  });
});
