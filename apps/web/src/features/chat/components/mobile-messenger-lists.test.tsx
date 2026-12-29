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
  (
    ...[scope]: [scope: string, search?: string, includeClosed?: boolean, unreadOnly?: boolean]
  ) => ({
    data: {
      pages: [
        {
          items: [
            {
              id: `conv-${scope}`,
              type: 'direct',
              title: 'Иван Петров',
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
  useScopedConversations: (
    scope: string,
    search?: string,
    includeClosed?: boolean,
    unreadOnly?: boolean,
  ) => scopedMock(scope, search, includeClosed, unreadOnly),
}));

vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: {
      items: [
        {
          id: 'u-2',
          displayName: 'Гринюк (Ермакович) Анна Сергеевна',
          avatarUrl: null,
          status: 'active',
          positionName: 'Инженер',
          departmentName: 'Отдел ГИП',
        },
      ],
    },
  }),
}));

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user?: { id: string } }) => unknown) =>
    selector({ user: { id: 'me' } }),
}));

vi.mock('../../../shared/ui/person-avatar.js', () => ({
  PersonAvatar: ({ name }: { name: string }) => <span data-avatar={name} />,
}));

vi.mock('../../../shared/chat/project-space-queries.js', () => ({
  useMessengerProjects: () => ({
    data: {
      pages: [
        {
          items: [{ id: 'proj-1', name: 'ЖК Северный' } as unknown as ProjectMessengerItem],
        },
      ],
    },
    isLoading: false,
  }),
}));

vi.mock('./project-space/project-list.js', () => ({
  ProjectList: ({
    projects,
    onSelect,
  }: {
    projects: ProjectMessengerItem[];
    onSelect: (p: ProjectMessengerItem) => void;
  }) => (
    <div>
      {projects.map((p) => (
        <button key={p.id} type="button" onClick={() => onSelect(p)}>
          {p.name}
        </button>
      ))}
    </div>
  ),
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

  it('рендерит 2 вкладки в MobileTabPager, грузит чаты и проекты и переключает вкладки', () => {
    const onTabChange = vi.fn();
    const onSelect = vi.fn();
    const onSelectProject = vi.fn();
    const unread: ChatUnreadSummary = {
      chats: { urgent: 0, important: 2, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 5, quiet: 0 },
      total: { urgent: 0, important: 2, normal: 5, quiet: 0 },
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

    expect(scopedMock).toHaveBeenCalledWith('chats', '', false, false);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.textContent).toContain('2');
    expect(tabs[1]?.textContent).toContain('5');

    fireEvent.click(screen.getByRole('button', { name: 'Иван Петров' }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'conv-chats' }));

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.chat.projects) }));
    expect(onTabChange).toHaveBeenCalledWith('projects');

    rerender(
      <MobileMessengerLists
        tab="projects"
        unread={unread}
        onTabChange={onTabChange}
        onSelect={onSelect}
        onSelectProject={onSelectProject}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'ЖК Северный' }));
    expect(onSelectProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'proj-1' }));
  });

  it('на мобильной вкладке «Чаты» фокус в поиске показывает сотрудников, а «• Новые» включает фильтр', () => {
    const onOpenDirectChat = vi.fn();
    const unread: ChatUnreadSummary = {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    };
    render(
      <MobileMessengerLists
        tab="chats"
        unread={unread}
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onOpenDirectChat={onOpenDirectChat}
        onSelectProject={vi.fn()}
      />,
    );

    const searchInput = screen.getByRole('textbox', { name: ui.common.search });
    fireEvent.focus(searchInput);
    expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
    expect(screen.getByText('Инженер')).not.toBeNull();
    expect(screen.getByText('Отдел ГИП')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Гринюк/ }));
    expect(onOpenDirectChat).toHaveBeenCalledWith('u-2');

    fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
    expect(scopedMock).toHaveBeenLastCalledWith('chats', '', false, true);
  });

  it('скрывает «• Новые» при нуле непрочитанных и авто-выключает фильтр (#2000)', () => {
    const empty: ChatUnreadSummary = {
      chats: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    };
    const { rerender } = render(
      <MobileMessengerLists
        tab="chats"
        unread={empty}
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onSelectProject={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeNull();

    rerender(
      <MobileMessengerLists
        tab="chats"
        unread={{
          chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
          projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
          total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
        }}
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onSelectProject={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
    expect(scopedMock).toHaveBeenLastCalledWith('chats', '', false, true);

    rerender(
      <MobileMessengerLists
        tab="chats"
        unread={empty}
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onSelectProject={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeNull();
    expect(scopedMock).toHaveBeenLastCalledWith('chats', '', false, false);

    rerender(
      <MobileMessengerLists
        tab="chats"
        unread={{
          chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
          projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
          total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
        }}
        onTabChange={vi.fn()}
        onSelect={vi.fn()}
        onSelectProject={vi.fn()}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(scopedMock).toHaveBeenLastCalledWith('chats', '', false, false);
  });
});
