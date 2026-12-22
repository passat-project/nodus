// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ProjectFeedCard,
  type ProjectMessengerItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  feedPages: [] as Array<{ items: ProjectFeedCard[]; nextCursor: string | null }>,
  hasNextPage: false,
  fetchNextPage: vi.fn().mockResolvedValue({ isError: false, data: { pages: [{}] } }),
  followMutate: vi.fn(),
  joinMutate: vi.fn(),
  patchMutate: vi.fn(),
  openCard: vi.fn(),
  flashTrigger: vi.fn(),
  convData: null as { id: string; readOnly?: boolean; canJoin?: boolean } | null,
}));

vi.mock('../../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mocks.openCard,
}));
vi.mock('../../../../shared/chat/jump-store.js', () => {
  const hook = (
    sel: (s: { messageId: string | null; flash: typeof mocks.flashTrigger }) => unknown,
  ) => sel({ messageId: null, flash: mocks.flashTrigger });
  hook.getState = () => ({ flash: mocks.flashTrigger });
  return { useFlashStore: hook };
});
vi.mock('../../../../shared/chat/use-viewport-read.js', () => ({
  useFeedViewportRead: () => {},
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="conv-pane">{conversationId}</div>
  ),
}));
vi.mock('../../../../shared/chat/thread-pane.js', () => ({
  ThreadPane: ({ threadRootId }: { threadRootId: string }) => (
    <div data-testid="thread-pane">{threadRootId}</div>
  ),
}));
vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  useProjectFeed: () => ({
    data: { pages: mocks.feedPages },
    isLoading: false,
    hasNextPage: mocks.hasNextPage,
    isFetchingNextPage: false,
    fetchNextPage: mocks.fetchNextPage,
  }),
  usePatchMessengerProject: () => ({ mutate: mocks.patchMutate, isPending: false }),
  useFollowConversation: () => ({ mutate: mocks.followMutate, isPending: false }),
  useJoinConversation: () => ({ mutate: mocks.joinMutate, isPending: false }),
  useConversationById: () => ({ data: mocks.convData }),
}));

import { ProjectDiscussionSplit } from './project-discussion-drawer.js';
import { ProjectFeedCardView } from './project-feed-card.js';
import { ProjectSpaceEmpty } from './project-feed-empty.js';
import { ProjectFeed } from './project-feed.js';
import { ProjectList } from './project-list.js';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

function makeCard(overrides: Partial<ProjectFeedCard> = {}): ProjectFeedCard {
  return {
    id: 'card-1',
    kind: 'task',
    conversationId: 'conv-1',
    title: 'Проверить узел АР',
    entityId: 'task-1',
    entityNumber: '№12',
    entityStatus: 'В работе',
    entityClosed: false,
    rootMessageId: null,
    rootSeq: null,
    at: '2026-12-10T10:00:00.000Z',
    isMember: true,
    canJoin: false,
    following: true,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    hiddenCount: 2,
    totalRepliesCount: 4,
    participants: [{ id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null }],
    previewMessages: [
      {
        id: 'm-1',
        seq: 1,
        author: { id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null },
        text: 'Первый текст',
        createdAt: '2026-12-10T09:50:00.000Z',
        hasAttachments: false,
        urgent: false,
      },
      {
        id: 'm-2',
        seq: 2,
        author: { id: 'u-2', displayName: 'Боб Петров', avatarUrl: null },
        text: 'Срочно проверь',
        createdAt: '2026-12-10T10:00:00.000Z',
        hasAttachments: false,
        urgent: true,
      },
    ],
    ...overrides,
  };
}

describe('ProjectList, ProjectFeed & ProjectDiscussionSplit (#456)', () => {
  it('ProjectList: рендерит закреплённые и обычные проекты, поиск и кнопку Завершённые', () => {
    const projects: ProjectMessengerItem[] = [
      {
        id: 'p-1',
        name: 'Главный корпус',
        code: 'ГК-1',
        color: 'blue',
        icon: 'file-text',
        closed: false,
        hasFolders: true,
        pinned: true,
        muted: false,
        unread: { ...EMPTY_UNREAD_BUCKETS, urgent: 1 },
        lastActivityAt: '2026-12-10T10:00:00.000Z',
        lastPreview: {
          branchKind: 'project_node',
          branchTitle: 'АР',
          authorName: 'Алиса Иванова',
          text: 'Загрузили чертежи',
        },
      },
      {
        id: 'p-2',
        name: 'Склад',
        code: null,
        color: 'amber',
        icon: 'star',
        closed: true,
        hasFolders: false,
        pinned: false,
        muted: true,
        unread: { ...EMPTY_UNREAD_BUCKETS },
        lastActivityAt: null,
        lastPreview: null,
      },
    ];
    const onSelect = vi.fn();
    const onToggleClosed = vi.fn();
    wrap(
      <ProjectList
        projects={projects}
        includeClosed={false}
        searching={false}
        onToggleIncludeClosed={onToggleClosed}
        onSelect={onSelect}
      />,
    );

    fireEvent.click(screen.getByText('Главный корпус'));
    expect(onSelect).toHaveBeenCalledWith(projects[0]);
    fireEvent.click(screen.getByText('Завершённые'));
    expect(onToggleClosed).toHaveBeenCalled();

    cleanup();
    wrap(
      <ProjectList
        projects={[]}
        includeClosed={false}
        searching
        onToggleIncludeClosed={onToggleClosed}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByText('Проекты не найдены')).toBeTruthy();
  });

  it('ProjectFeed & ProjectFeedCardView: карточки разных типов, пустое состояние и кнопка к непрочитанному', () => {
    const onSwitchTab = vi.fn();
    mocks.feedPages = [{ items: [], nextCursor: null }];
    wrap(
      <ProjectFeed
        projectId="p-1"
        channelConversationId="ch-1"
        activeCardId={null}
        onToggleDiscussion={vi.fn()}
        onOpenDiscussion={vi.fn()}
        onSwitchTab={onSwitchTab}
      />,
    );
    fireEvent.click(screen.getByText('Перейти в Общий чат'));
    expect(onSwitchTab).toHaveBeenCalledWith('general');
    fireEvent.click(screen.getByText('Перейти в Канал'));
    expect(onSwitchTab).toHaveBeenCalledWith('channel');

    cleanup();
    const urgentNodeCard = makeCard({
      id: 'c-node',
      kind: 'project_node',
      following: false,
      unread: { ...EMPTY_UNREAD_BUCKETS, urgent: 1 },
    });
    const postCard = makeCard({
      id: 'c-post',
      kind: 'channel_post',
      rootMessageId: 'root-1',
      rootSeq: 5,
      unread: { ...EMPTY_UNREAD_BUCKETS, important: 2 },
    });
    // Блокер #1761: channel_post без ответов с обычным непрочитанным не теряет индикатор.
    const unreadPostNoReplies = makeCard({
      id: 'c-post-root-unread',
      kind: 'channel_post',
      rootMessageId: 'root-2',
      rootSeq: 6,
      totalRepliesCount: 0,
      unread: { ...EMPTY_UNREAD_BUCKETS, normal: 1 },
    });
    const letterCard = makeCard({
      id: 'c-letter',
      kind: 'letter',
      entityNumber: null,
      projectLabel: 'П-1 · Тестовый открытый проект',
      unread: { ...EMPTY_UNREAD_BUCKETS, quiet: 5 },
    });
    const genCard = makeCard({ id: 'c-gen', kind: 'project_chat', entityNumber: null });
    mocks.feedPages = [
      {
        items: [urgentNodeCard, postCard, unreadPostNoReplies, letterCard, genCard],
        nextCursor: null,
      },
    ];
    mocks.hasNextPage = true;
    const onOpen = vi.fn();
    wrap(
      <ProjectFeed
        projectId="p-1"
        channelConversationId="ch-1"
        activeCardId={null}
        onToggleDiscussion={vi.fn()}
        onOpenDiscussion={onOpen}
        onSwitchTab={onSwitchTab}
      />,
    );

    // Строка «Ещё N сообщений в обсуждении» убрана (#1761), полное название проекта и счётчик новых видны.
    expect(screen.queryByText(/Ещё .* в обсуждении/)).toBeNull();
    expect(screen.getByText('П-1 · Тестовый открытый проект')).toBeTruthy();
    expect(screen.getByText('+5 новых')).toBeTruthy();
    expect(screen.getByText('+2 новых')).toBeTruthy();
    expect(screen.getAllByText('+1 новое').length).toBe(2);
    const jumpBtn = screen.getByRole('button', { name: 'Есть срочное сообщение' });
    fireEvent.click(jumpBtn);
    expect(onOpen).toHaveBeenCalled();

    // Покрытие handleLoadOlder при клике «Загрузить более ранние».
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние' }));
    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1);
    mocks.hasNextPage = false;
  });

  it('ProjectDiscussionSplit: открывает ThreadPane/ConversationPane, Следить с откатом и Закрыть по Escape', () => {
    const onClose = vi.fn();
    const nodeCard = makeCard({ kind: 'project_node', following: true });
    mocks.followMutate.mockImplementation((_arg, opts?: { onError?: () => void }) => {
      opts?.onError?.();
    });
    wrap(
      <ProjectDiscussionSplit
        projectId="p-1"
        activeCard={nodeCard}
        onClose={onClose}
        header={<div>header</div>}
      >
        <div>body</div>
      </ProjectDiscussionSplit>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Перестать следить/i }));
    expect(mocks.followMutate).toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();

    cleanup();
    mocks.convData = { id: 'conv-ro', readOnly: true, canJoin: true };
    const roTaskCard = makeCard({ kind: 'task', isMember: false, canJoin: true });
    wrap(
      <ProjectDiscussionSplit projectId="p-1" activeCard={roTaskCard} onClose={onClose}>
        <div>body</div>
      </ProjectDiscussionSplit>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Следить' }));
    expect(mocks.joinMutate).toHaveBeenCalledWith('conv-1', expect.any(Object));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть задачу' }));
    expect(mocks.openCard).toHaveBeenCalled();

    cleanup();
    const postCard = makeCard({ kind: 'channel_post', rootMessageId: 'root-99' });
    wrap(<ProjectFeedCardView card={postCard} open onToggleDiscussion={vi.fn()} />);
    expect(screen.getByText('Свернуть')).toBeTruthy();

    cleanup();
    wrap(<ProjectSpaceEmpty title="Нет канала" />);
    expect(screen.getByText('Нет канала')).toBeTruthy();
  });
});
