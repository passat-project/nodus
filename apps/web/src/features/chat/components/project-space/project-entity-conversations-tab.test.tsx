// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  ui,
  type ConversationListItem,
} from '@nodus/contracts';

const h = vi.hoisted(() => ({
  openCard: vi.fn(),
  openTaskCreate: vi.fn(),
  updateMutate: vi.fn(),
  items: [] as ConversationListItem[],
  conversationsSpy: vi.fn(),
  spaceSummary: {
    tasksUnread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
    lettersUnread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    hasLetters: true,
    pinned: false,
    muted: false,
  },
}));

vi.mock('../../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => h.openCard }));
vi.mock('../../../../shared/tasks/task-create-store.js', () => ({
  openTaskCreate: h.openTaskCreate,
}));
vi.mock('../../../../shared/chat/conversation-actions.js', () => ({
  useUpdateConversation: () => ({ mutate: h.updateMutate, isPending: false }),
}));
vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  useProjectSpaceConversations: (...args: unknown[]) => {
    h.conversationsSpy(...args);
    return {
      data: { pages: [{ items: h.items, nextCursor: null }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    };
  },
  useProjectSpaceSummary: () => ({ data: h.spaceSummary }),
  useConversationById: () => ({ data: null }),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="entity-conv-pane">{conversationId}</div>
  ),
}));

import { ProjectEntityConversationsTab } from './project-entity-conversations-tab.js';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.items = [];
  h.spaceSummary = {
    tasksUnread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
    lettersUnread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    hasLetters: true,
    pinned: false,
    muted: false,
  };
});

const wrap = (node: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
};

const makeTaskConv = (): ConversationListItem =>
  ({
    id: 'conv-task-1',
    type: 'task',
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
    project: { id: 'p-open', name: 'Открытый объект', code: 'ОО-1', color: 'blue' },
    task: {
      id: 'task-1',
      number: 42,
      title: 'Проверить узлы кровли',
      stageName: 'В работе',
      dueDate: '2020-01-01',
      assignee: { id: 'u-2', displayName: 'Иванов Пётр Сергеевич', avatarUrl: null },
    },
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage: {
      id: 'm-1',
      seq: 1,
      kind: 'text',
      text: 'Готово к проверке',
      textFormat: 'plain',
      author: { id: 'u-2', displayName: 'Иванов Пётр', avatarUrl: null },
      createdAt: '2026-12-14T10:00:00.000Z',
      deletedAt: null,
      readAt: null,
      attachments: [],
    },
    lastActivityAt: '2026-12-14T10:00:00.000Z',
    unreadCount: 2,
    unread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
    myLastReadSeq: 0,
    pinned: true,
    muted: false,
    snoozed: false,
    entityClosed: false,
  }) as unknown as ConversationListItem;

describe('ProjectEntityConversationsTab + Row + DiscussionPane (#1510)', () => {
  it('отображает строки задач, фильтр непрочитанных, создание задачи, выбор, мьют и переход в карточку', () => {
    h.items = [makeTaskConv()];
    wrap(<ProjectEntityConversationsTab projectId={NO_PROJECT_SPACE_ID} kind="task" />);

    expect(screen.getByText(/Проверить узлы кровли/)).toBeTruthy();
    expect(screen.getByText('Открытый объект')).toBeTruthy();
    expect(screen.getByText('В работе')).toBeTruthy();

    // Кнопка «+» создания задачи без projectId в виртуальном «Без проекта».
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.createTask }));
    expect(h.openTaskCreate).toHaveBeenCalledWith({});

    // Поиск, 1-клик фильтр непрочитанных и тоггл завершённых.
    const input = screen.getByPlaceholderText(ui.chat.projectSpace.searchTasksPlaceholder);
    fireEvent.change(input, { target: { value: 'кровля' } });
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.showClosed }));

    // Выбор задачи открывает правую панель с локальным мьютом и кнопкой «Открыть задачу».
    fireEvent.click(screen.getByText(/Проверить узлы кровли/));
    expect(screen.getByTestId('entity-conv-pane').textContent).toBe('conv-task-1');

    fireEvent.click(
      screen.getByRole('button', { name: ui.chat.projectSpace.muteConversationHint }),
    );
    expect(h.updateMutate).toHaveBeenCalledWith({
      id: 'conv-task-1',
      body: { muted: true },
    });

    fireEvent.click(screen.getByRole('button', { name: ui.chat.openTask }));
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'task-1' });

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('entity-conv-pane')).toBeNull();
  });

  it('скрывает «• Новые» без непрочитанных и авто-выключает фильтр при уходе в ноль (#2000)', () => {
    h.items = [makeTaskConv()];
    h.spaceSummary = {
      ...h.spaceSummary,
      tasksUnread: { ...EMPTY_UNREAD_BUCKETS },
    };
    const view = wrap(<ProjectEntityConversationsTab projectId="proj-1" kind="task" />);
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeNull();

    cleanup();
    h.spaceSummary = {
      ...h.spaceSummary,
      tasksUnread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    };
    const live = wrap(<ProjectEntityConversationsTab projectId="proj-1" kind="task" />);
    const toggle = screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(h.conversationsSpy).toHaveBeenLastCalledWith(
      'proj-1',
      'task',
      expect.objectContaining({ unreadOnly: true }),
    );

    h.spaceSummary = {
      ...h.spaceSummary,
      tasksUnread: { ...EMPTY_UNREAD_BUCKETS },
    };
    live.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectEntityConversationsTab projectId="proj-1" kind="task" />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeNull();
    expect(h.conversationsSpy).toHaveBeenLastCalledWith(
      'proj-1',
      'task',
      expect.objectContaining({ unreadOnly: false }),
    );

    h.spaceSummary = {
      ...h.spaceSummary,
      tasksUnread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    };
    live.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectEntityConversationsTab projectId="proj-1" kind="task" />
      </QueryClientProvider>,
    );
    expect(
      screen
        .getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(h.conversationsSpy).toHaveBeenLastCalledWith(
      'proj-1',
      'task',
      expect.objectContaining({ unreadOnly: false }),
    );
    view.unmount();
  });

  it('рендерит пустую вкладку писем и строку письма с контрагентом', () => {
    h.items = [
      {
        ...makeTaskConv(),
        id: 'conv-letter-1',
        type: 'letter',
        task: null,
        letter: {
          id: 'letter-1',
          regNumber: 'ВХ-100',
          subject: 'Согласование ТУ',
          counterpartyName: 'Минскэнерго',
          responseDeadline: '2026-12-20',
          stageName: 'На исполнении',
        },
        unread: { ...EMPTY_UNREAD_BUCKETS },
        entityClosed: true,
      } as unknown as ConversationListItem,
    ];
    wrap(<ProjectEntityConversationsTab projectId="proj-1" kind="letter" />);
    expect(screen.getByText('Минскэнерго')).toBeTruthy();
    expect(screen.getByText(ui.chat.projectSpace.closedLetterBadge)).toBeTruthy();
  });

  it('строка с отметкой «Посмотреть позже» показывает заметные часы и бейдж непрочитанного (#1960)', () => {
    h.items = [
      {
        ...makeTaskConv(),
        snoozed: true,
        unreadCount: 2,
        unread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
      },
    ];
    const { container } = wrap(<ProjectEntityConversationsTab projectId="proj-1" kind="task" />);
    const clock = container.querySelector('svg[aria-label="Посмотреть позже"]');
    expect(clock?.getAttribute('class')).toContain('text-warning');
    expect(clock?.querySelector('title')?.textContent).toBe(ui.chat.convMenuViewLater);
    expect(screen.getByText('2')).toBeTruthy();
  });
});
