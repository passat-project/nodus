// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatUnreadSummary } from '@nodus/contracts';

const zeroUnread = () => ({
  chats: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  total: { urgent: 0, important: 0, normal: 0, quiet: 0 },
});

const ids = vi.hoisted(() => ({
  conv: '00000000-0000-4000-8000-0000000000a1',
  isMobile: false,
  projects: [] as Array<{ id: string; name: string }>,
  unread: {
    chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
  } as ChatUnreadSummary,
}));

const conversation = vi.hoisted(() => ({
  id: '00000000-0000-4000-8000-0000000000a1',
  type: 'task',
  title: 'Задача №1',
  avatarUrl: null,
  myRole: 'member',
  membersPreview: [],
  permissions: {},
  readOnly: false,
}));

const scopedConversationsSpy = vi.fn<
  (...args: unknown[]) => { data: { pages: Array<{ items: (typeof conversation)[] }> } }
>(() => ({
  data: { pages: [{ items: [conversation] }] },
}));

vi.mock('../api/chat-api.js', () => ({
  useConversations: () => ({ data: { items: [conversation] }, isError: false }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useScopedConversations: (...args: unknown[]) => scopedConversationsSpy(...args),
  useActiveConversation: () => conversation,
  useChatUnreadSummary: () => ({ data: ids.unread }),
}));
vi.mock('../../../shared/chat/use-removed-conversation-redirect.js', () => ({
  useRemovedConversationRedirect: () => undefined,
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({ data: { items: [] } }),
  useActiveUsersList: () => ({
    data: {
      items: [
        {
          id: 'u-anna',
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
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => ids.isMobile,
}));
vi.mock('../../../shared/chat/project-space-queries.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/chat/project-space-queries.js')>();
  return {
    ...actual,
    useMessengerProjects: () => ({
      data: { pages: [{ items: ids.projects }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    }),
  };
});
vi.mock('./project-space/project-space.js', () => ({
  ProjectSpace: ({ onBackToList }: { onBackToList?: () => void }) => (
    <button type="button" onClick={onBackToList}>
      назад из проекта
    </button>
  ),
}));
vi.mock('../../../shared/chat/conversation-open-responder.js', () => ({
  ConversationOpenResponder: () => null,
}));
vi.mock('./conversation-list.js', () => ({
  ConversationList: ({
    header,
    conversations = [],
    onSelect,
  }: {
    header?: ReactNode;
    conversations?: Array<{ id: string; type?: string }>;
    onSelect: (conversation: { id: string; type: string }) => void;
  }) => (
    <div>
      {header}
      <div data-testid="conversation-ids">
        {conversations.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect({ id: item.id, type: item.type ?? 'direct' })}
          >
            {item.id}
          </button>
        ))}
      </div>
      <button type="button" onClick={() => onSelect({ id: 'c-2', type: 'task' })}>
        выбрать беседу
      </button>
    </div>
  ),
}));
vi.mock('./chat-workspace.js', () => ({ ChatWorkspace: () => null }));
vi.mock('./chat-create-dialog.js', () => ({ ChatCreateDialog: () => null }));
vi.mock('./chat-settings.js', () => ({ ChatSettings: () => null }));
vi.mock('../../../shared/ui/person-avatar.js', () => ({ PersonAvatar: () => null }));
vi.mock('../../../shared/tasks/task-create-store.js', () => ({ openTaskCreate: vi.fn() }));

import {
  stageMessengerConversation,
  type MessengerTabId,
} from '../../../shared/chat/messenger-nav.js';
import { MessengerBody } from './messenger-body.js';

afterEach(cleanup);

function mount(
  onTabChange: (tab: MessengerTabId) => void,
  onSelectConversation: (id: string, type?: string) => void = vi.fn(),
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(
    <MessengerBody
      tab="chats"
      conversationId={ids.conv}
      onSelectConversation={onSelectConversation}
      threadRootId={null}
      onOpenThread={vi.fn()}
      onCloseThread={vi.fn()}
      onTabChange={onTabChange}
    />,
    { wrapper },
  );
}

describe('MessengerBody (#719, #1510)', () => {
  it('внешнее открытие беседы задачи переключает вкладку на «Проекты»', () => {
    stageMessengerConversation(ids.conv);
    const onTabChange = vi.fn();

    mount(onTabChange);

    expect(onTabChange).toHaveBeenCalledWith('projects');
  });

  it('выбор строки списка передаёт хост-тип беседы (#1062)', () => {
    const onSelect = vi.fn();
    mount(vi.fn(), onSelect);
    fireEvent.click(screen.getByRole('button', { name: 'выбрать беседу' }));
    expect(onSelect).toHaveBeenCalledWith('c-2', 'task');
  });

  it('поиск синхронизирует сотрудников и чаты единым debounce 250 мс и уважает «• Новые» (#1589)', () => {
    vi.useFakeTimers();
    try {
      scopedConversationsSpy.mockClear();
      mount(vi.fn());

      const input = screen.getByRole('textbox', { name: ui.common.search });
      fireEvent.focus(input);
      // По фокусу с пустым поиском — сразу весь список сотрудников.
      expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();

      // Первые < 250 мс при вводе первой буквы остаётся каталог сотрудников без мерцания обычных чатов.
      fireEvent.change(input, { target: { value: 'инженер' } });
      expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'выбрать беседу' })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(260);
      });
      expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', 'инженер', false, false);

      // При включении «• Новые» сотрудники скрываются, а в запрос идёт unreadOnly=true.
      fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
      expect(screen.queryByText('Гринюк (Ермакович) Анна')).toBeNull();
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', 'инженер', false, true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('скрывает «• Новые» без непрочитанных в текущей вкладке и авто-выключает фильтр (#2000)', () => {
    ids.unread = zeroUnread();
    try {
      const { unmount } = render(
        <QueryClientProvider client={new QueryClient()}>
          <MessengerBody
            tab="chats"
            conversationId={ids.conv}
            onSelectConversation={vi.fn()}
            threadRootId={null}
            onOpenThread={vi.fn()}
            onCloseThread={vi.fn()}
            onTabChange={vi.fn()}
          />
        </QueryClientProvider>,
      );
      expect(
        screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
      ).toBeNull();
      unmount();

      ids.unread = {
        chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
        projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      };
      const live = render(
        <QueryClientProvider client={new QueryClient()}>
          <MessengerBody
            tab="chats"
            conversationId={ids.conv}
            onSelectConversation={vi.fn()}
            threadRootId={null}
            onOpenThread={vi.fn()}
            onCloseThread={vi.fn()}
            onTabChange={vi.fn()}
          />
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, true);

      ids.unread = zeroUnread();
      live.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <MessengerBody
            tab="chats"
            conversationId={ids.conv}
            onSelectConversation={vi.fn()}
            threadRootId={null}
            onOpenThread={vi.fn()}
            onCloseThread={vi.fn()}
            onTabChange={vi.fn()}
          />
        </QueryClientProvider>,
      );
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, false);
    } finally {
      ids.unread = {
        chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
        projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      };
    }
  });

  it('открытый чат из «• Новые» остаётся в списке, пока он открыт (#2000)', () => {
    const prevUnread = ids.unread;
    const origImpl = scopedConversationsSpy.getMockImplementation();
    const convA = { ...conversation, id: 'conv-a' };
    const convB = { ...conversation, id: 'conv-b' };
    ids.unread = {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    };
    scopedConversationsSpy.mockImplementation((...args: unknown[]) => {
      const unreadOnly = args[3] === true;
      const zero = ids.unread.total.important === 0;
      return {
        data: { pages: [{ items: unreadOnly && zero ? [] : [convA, convB] }] },
      };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (conversationId?: string) => (
      <QueryClientProvider client={client}>
        <MessengerBody
          tab="chats"
          conversationId={conversationId}
          onSelectConversation={vi.fn()}
          threadRootId={null}
          onOpenThread={vi.fn()}
          onCloseThread={vi.fn()}
          onTabChange={vi.fn()}
        />
      </QueryClientProvider>
    );
    try {
      const rendered = render(view());
      fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
      expect(screen.getByRole('button', { name: 'conv-a' })).toBeTruthy();

      // Открыли conv-a → прочтение обнулило его unreadOnly-строку и сводку.
      fireEvent.click(screen.getByRole('button', { name: 'conv-a' }));
      ids.unread = zeroUnread();
      rendered.rerender(view('conv-a'));

      expect(screen.getByRole('button', { name: 'conv-a' })).toBeTruthy();
      expect(
        screen
          .getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, true);

      // Выключили фильтр — заморозка снята.
      fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, false);
    } finally {
      ids.unread = prevUnread;
      if (origImpl) scopedConversationsSpy.mockImplementation(origImpl);
      else scopedConversationsSpy.mockReset();
    }
  });

  it('сохраняет единый DOM-узел .chat-wallpaper при переключении «Чаты ↔ Проекты» (#1613)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { container, rerender } = render(
      <MessengerBody
        tab="chats"
        conversationId={ids.conv}
        onSelectConversation={vi.fn()}
        threadRootId={null}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
        onTabChange={vi.fn()}
      />,
      { wrapper },
    );

    const wallpaperChats = container.querySelector('.chat-wallpaper');
    expect(wallpaperChats).not.toBeNull();

    rerender(
      <MessengerBody
        tab="projects"
        conversationId={undefined}
        onSelectConversation={vi.fn()}
        threadRootId={null}
        onOpenThread={vi.fn()}
        onCloseThread={vi.fn()}
        onTabChange={vi.fn()}
      />,
    );

    const wallpaperProjects = container.querySelector('.chat-wallpaper');
    expect(wallpaperProjects).toBe(wallpaperChats);
  });

  it('на мобильном в «Проектах» вызывает onBackToList при возврате из проекта (#1613)', async () => {
    ids.isMobile = true;
    ids.projects = [{ id: 'proj-1', name: 'Проект 1' }];
    const onBackToList = vi.fn();
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      render(
        <MessengerBody
          tab="projects"
          conversationId={ids.conv}
          onSelectConversation={vi.fn()}
          threadRootId={null}
          onOpenThread={vi.fn()}
          onCloseThread={vi.fn()}
          onTabChange={vi.fn()}
          onBackToList={onBackToList}
        />,
        { wrapper },
      );

      const backBtn = await screen.findByRole('button', { name: 'назад из проекта' });
      fireEvent.click(backBtn);
      expect(onBackToList).toHaveBeenCalledTimes(1);
    } finally {
      ids.isMobile = false;
      ids.projects = [];
    }
  });
});
