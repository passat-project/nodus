// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatUnreadSummary } from '@nodus/contracts';

const zeroUnread = () => ({
  chats: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  total: { urgent: 0, important: 0, normal: 0, quiet: 0 },
});

const oneUnread = (): ChatUnreadSummary => ({
  chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
  projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
  total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
});

const ids = vi.hoisted(() => ({
  conv: '00000000-0000-4000-8000-0000000000a1',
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
  useConversationById: (id?: string) => (id ? { ...conversation, id } : undefined),
}));
vi.mock('../../../shared/chat/use-removed-conversation-redirect.js', () => ({
  useRemovedConversationRedirect: () => undefined,
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({ data: { items: [] } }),
  useActiveUsersList: () => ({ data: { items: [] } }),
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => false,
}));
vi.mock('../../../shared/chat/project-space-queries.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/chat/project-space-queries.js')>();
  return {
    ...actual,
    useMessengerProjects: () => ({
      data: { pages: [{ items: [] }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    }),
  };
});
vi.mock('./project-space/project-space.js', () => ({
  ProjectSpace: () => null,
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
  ),
}));
vi.mock('./chat-workspace.js', () => ({ ChatWorkspace: () => null }));
vi.mock('./chat-create-dialog.js', () => ({ ChatCreateDialog: () => null }));
vi.mock('./chat-settings.js', () => ({ ChatSettings: () => null }));
vi.mock('../../../shared/ui/person-avatar.js', () => ({ PersonAvatar: () => null }));
vi.mock('../../../shared/tasks/task-create-store.js', () => ({ openTaskCreate: vi.fn() }));

import { MessengerBody } from './messenger-body.js';

afterEach(cleanup);

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe('MessengerBody — живой фильтр «• Новые» (#2000)', () => {
  it('скрывает «• Новые» без непрочитанных в текущей вкладке и авто-выключает фильтр', () => {
    ids.unread = zeroUnread();
    try {
      const client = makeClient();
      const view = () => (
        <QueryClientProvider client={client}>
          <MessengerBody
            tab="chats"
            conversationId={ids.conv}
            onSelectConversation={vi.fn()}
            threadRootId={null}
            onOpenThread={vi.fn()}
            onCloseThread={vi.fn()}
            onTabChange={vi.fn()}
          />
        </QueryClientProvider>
      );
      const { unmount } = render(view());
      expect(
        screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
      ).toBeNull();
      unmount();

      ids.unread = oneUnread();
      const live = render(view());
      fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, true);

      ids.unread = zeroUnread();
      live.rerender(view());
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, false);

      // Фильтр авто-выключен и не включается сам, когда непрочитанные снова появились.
      ids.unread = oneUnread();
      live.rerender(view());
      expect(
        screen
          .getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle })
          .getAttribute('aria-pressed'),
      ).toBe('false');
      expect(scopedConversationsSpy).toHaveBeenLastCalledWith('chats', '', false, false);
    } finally {
      ids.unread = oneUnread();
    }
  });

  it('открытый чат из «• Новые» остаётся в списке, пока он открыт', () => {
    const prevUnread = ids.unread;
    const origImpl = scopedConversationsSpy.getMockImplementation();
    const convA = { ...conversation, id: 'conv-a' };
    const convB = { ...conversation, id: 'conv-b' };
    ids.unread = oneUnread();
    scopedConversationsSpy.mockImplementation((...args: unknown[]) => {
      const unreadOnly = args[3] === true;
      const zero = ids.unread.total.important === 0;
      return {
        data: { pages: [{ items: unreadOnly && zero ? [] : [convA, convB] }] },
      };
    });
    const client = makeClient();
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

  it('снимает заморозку при уходе внешней навигацией и не воскрешает прочитанный чат при возврате «Назад» (#2000)', () => {
    const prevUnread = ids.unread;
    const origImpl = scopedConversationsSpy.getMockImplementation();
    const convA = { ...conversation, id: 'conv-a' };
    const convB = { ...conversation, id: 'conv-b' };
    let convARead = false;
    ids.unread = oneUnread();
    scopedConversationsSpy.mockImplementation((...args: unknown[]) => {
      const unreadOnly = args[3] === true;
      return {
        data: { pages: [{ items: unreadOnly && convARead ? [convB] : [convA, convB] }] },
      };
    });
    const client = makeClient();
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
      fireEvent.click(screen.getByRole('button', { name: 'conv-a' }));
      convARead = true;
      rendered.rerender(view('conv-a'));
      expect(screen.getByRole('button', { name: 'conv-a' })).toBeTruthy();

      // Внешняя навигация в другой чат (RightRail / ссылка / история) снимает заморозку conv-a.
      rendered.rerender(view('conv-b'));
      expect(screen.queryByRole('button', { name: 'conv-a' })).toBeNull();

      // Возврат «Назад» в уже прочитанный conv-a не воскрешает его в «• Новые».
      rendered.rerender(view('conv-a'));
      expect(screen.queryByRole('button', { name: 'conv-a' })).toBeNull();
    } finally {
      ids.unread = prevUnread;
      if (origImpl) scopedConversationsSpy.mockImplementation(origImpl);
      else scopedConversationsSpy.mockReset();
    }
  });
});
