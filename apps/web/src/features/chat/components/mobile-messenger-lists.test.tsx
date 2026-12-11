// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { MobileMessengerLists } from './mobile-messenger-lists.js';

const scopedMock = vi.fn(
  (...[scope]: [scope: string, search?: string, includeClosed?: boolean]) => ({
    data: {
      pages: [
        {
          items: [
            {
              id: `conv-${scope}`,
              type: scope === 'tasks' ? 'task' : scope === 'letters' ? 'letter' : 'direct',
              title:
                scope === 'tasks'
                  ? 'Чат задачи #1'
                  : scope === 'letters'
                    ? 'Чат письма #1'
                    : 'Иван Петров',
            } as unknown as ConversationListItem,
          ],
        },
      ],
    },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
);

vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useScopedConversations: (scope: string, search?: string, includeClosed?: boolean) =>
    scopedMock(scope, search, includeClosed),
}));

vi.mock('../../../shared/chat/project-space-queries.js', () => ({
  useMessengerProjects: () => ({
    data: { pages: [{ items: [] as ProjectMessengerItem[] }] },
    isLoading: false,
  }),
}));

vi.mock('./project-space/project-list.js', () => ({
  ProjectList: () => <div />,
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

  it('рендерит 4 вкладки в MobileTabPager, грузит скоуп активной вкладки и переключает вкладки', () => {
    const onTabChange = vi.fn();
    const onSelect = vi.fn();
    const onSelectProject = vi.fn();
    const unread: ChatUnreadSummary = {
      chats: { urgent: 0, important: 2, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 1, quiet: 0 },
      tasks: { urgent: 0, important: 0, normal: 3, quiet: 0 },
      letters: { urgent: 0, important: 4, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 6, normal: 4, quiet: 0 },
    };
    const { rerender } = render(
      <MobileMessengerLists
        tab="chats"
        unread={unread}
        onTabChange={onTabChange}
        onSelect={onSelect}
        onSelectProject={onSelectProject}
      />,
    );

    expect(scopedMock).toHaveBeenCalledWith('chats', '', false);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    expect(tabs[0]?.textContent).toContain('2');
    expect(tabs[1]?.textContent).toContain('1');
    expect(tabs[2]?.textContent).toContain('3');
    expect(tabs[3]?.textContent).toContain('4');

    fireEvent.click(screen.getByRole('button', { name: 'Иван Петров' }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'conv-chats' }));

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.chat.tasks) }));
    expect(onTabChange).toHaveBeenCalledWith('tasks');

    rerender(
      <MobileMessengerLists
        tab="tasks"
        unread={unread}
        onTabChange={onTabChange}
        onSelect={onSelect}
        onSelectProject={onSelectProject}
      />,
    );
    expect(scopedMock).toHaveBeenCalledWith('tasks', '', false);
    expect(screen.getByRole('button', { name: 'Чат задачи #1' })).toBeTruthy();
  });
});
