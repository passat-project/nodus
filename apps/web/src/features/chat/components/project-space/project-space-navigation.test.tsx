// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ConversationListItem,
  type NodeKind,
  type ProjectMessengerItem,
  type ProjectNode,
  type ProjectNodeSummaryItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openCard: vi.fn(),
  nodeConv: null as ConversationListItem | null,
  nodes: [] as ProjectNode[],
  kinds: [] as NodeKind[],
}));

vi.mock('../../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mocks.openCard,
}));
vi.mock('../../../../shared/api/project-structure.js', () => ({
  useProjectStructure: () => ({
    data: { nodes: mocks.nodes, kinds: mocks.kinds },
    isLoading: false,
  }),
}));
vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useProjectConversation: () => ({
    data: { id: 'conv-ch', type: 'project_channel', unread: { ...EMPTY_UNREAD_BUCKETS } },
  }),
}));
vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  useProjectChatConversation: () => ({
    data: { id: 'conv-gen', type: 'project_chat', unread: { ...EMPTY_UNREAD_BUCKETS } },
  }),
  useProjectNodesSummary: () => ({
    data: {
      items: [
        {
          nodeId: 'n-1',
          conversationId: 'conv-n1',
          following: true,
          unread: { ...EMPTY_UNREAD_BUCKETS },
          lastActivityAt: null,
          messageCount: 1,
        } satisfies ProjectNodeSummaryItem,
      ],
    },
  }),
  useProjectNodeConversation: (_pid: string, nodeId: string | null) => ({
    data: nodeId
      ? {
          conversation: mocks.nodeConv,
          node: { id: nodeId, projectId: 'p-1', name: 'Раздел АР', code: 'АР' },
        }
      : undefined,
  }),
  useSendFirstNodeMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useFollowConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useProjectFeed: () => ({ data: { pages: [{ items: [], nextCursor: null }] }, isLoading: false }),
  useProjectSpaceSummary: () => ({
    data: {
      tasksUnread: { ...EMPTY_UNREAD_BUCKETS },
      lettersUnread: { ...EMPTY_UNREAD_BUCKETS },
      hasLetters: true,
      membersCount: 3,
      pinned: false,
      muted: false,
    },
  }),
  useProjectSpaceConversations: () => ({
    data: { pages: [{ items: [], nextCursor: null }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
  useConversationById: (id: string | null) => ({
    data: id ? ({ id, type: 'task', title: 'Целевая задача' } as ConversationListItem) : null,
  }),
}));
vi.mock('../../../../shared/chat/channel-view.js', () => ({
  ChannelView: ({
    conversationId,
    threadRootId,
    header,
  }: {
    conversationId: string;
    threadRootId: string | null;
    header?: ReactNode;
  }) => (
    <div>
      {header}
      <div data-testid="channel-view">
        {conversationId}:{threadRootId ?? 'root'}
      </div>
    </div>
  ),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="conv-pane">{conversationId}</div>
  ),
}));
vi.mock('../../../../shared/chat/chat-side-panel.js', () => ({
  ChatPanelToggle: ({ onToggle }: { onToggle: () => void }) => (
    <button type="button" onClick={onToggle}>
      toggle-side
    </button>
  ),
}));
vi.mock('./project-side-panel.js', () => ({
  ProjectSidePanel: ({
    open,
    onJumpConversation,
  }: {
    open: boolean;
    onJumpConversation?: (convId: string, msgId: string, threadId: string | null) => void;
  }) => (
    <div data-testid="side-panel">
      {open ? 'open' : 'closed'}
      <button
        type="button"
        data-testid="jump-general"
        onClick={() => onJumpConversation?.('conv-gen', 'm-1', null)}
      >
        jump-general
      </button>
    </div>
  ),
}));
vi.mock('../../../../shared/chat/chat-composer.js', () => ({
  ChatComposer: () => <div data-testid="lazy-composer" />,
}));
vi.mock('./project-feed.js', () => ({
  ProjectFeed: () => <div data-testid="project-feed" />,
}));
vi.mock('./project-discussion-drawer.js', () => ({
  ProjectDiscussionSplit: ({ header, children }: { header?: ReactNode; children: ReactNode }) => (
    <div>
      {header}
      {children}
    </div>
  ),
}));

import { ProjectSpace } from './project-space.js';

beforeAll(() => {
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  cleanup();
  mocks.nodeConv = null;
  mocks.nodes = [];
});

const PROJECT: ProjectMessengerItem = {
  id: 'p-1',
  name: 'ЖК Северный',
  code: 'СЕВ-1',
  color: 'sky',
  closed: false,
  hasFolders: true,
  pinned: false,
  muted: false,
  unread: { ...EMPTY_UNREAD_BUCKETS },
  lastActivityAt: null,
  lastPreview: null,
};

function renderWithQuery(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('ProjectSpace — внешняя навигация по targetConversationId (Р11 #1395)', () => {
  it('переключает вкладку на «Канал» и открывает целевой тред', () => {
    renderWithQuery(
      <ProjectSpace
        project={PROJECT}
        targetConversationId="conv-ch"
        targetThreadRootId="root-42"
      />,
    );
    expect(screen.getByTestId('channel-view').textContent).toBe('conv-ch:root-42');
  });

  it('переключает вкладку на «Общий чат» для project_chat', () => {
    renderWithQuery(<ProjectSpace project={PROJECT} targetConversationId="conv-gen" />);
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-gen');
  });

  it('переключает вкладку на «Папки» и выбирает целевую папку по conversationId', () => {
    mocks.nodes = [
      {
        id: 'n-1',
        projectId: 'p-1',
        parentId: null,
        kindId: 'k-1',
        name: 'Раздел АР',
        code: 'АР',
        order: 'a0',
        customFields: {},
        createdAt: '2026-12-01T10:00:00.000Z',
        taskCount: 0,
        openTaskCount: 0,
      } as unknown as ProjectNode,
    ];
    mocks.nodeConv = { id: 'conv-n1', type: 'project_node' } as ConversationListItem;

    renderWithQuery(<ProjectSpace project={PROJECT} targetConversationId="conv-n1" />);
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-n1');
  });

  it('переключает вкладку на «Задачи» при targetConversation.type === task (#1510)', () => {
    const taskConv = {
      id: 'conv-t1',
      type: 'task',
      title: 'Сделать расчёт',
    } as ConversationListItem;
    renderWithQuery(
      <ProjectSpace
        project={PROJECT}
        targetConversationId="conv-t1"
        targetConversation={taskConv}
      />,
    );
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-t1');
  });

  it('локальный прыжок из боковой панели не откатывается на внешний targetConversationId после сброса localJump (#1510)', () => {
    const taskConv = {
      id: 'conv-t1',
      type: 'task',
      title: 'Внешняя задача',
    } as ConversationListItem;
    renderWithQuery(
      <ProjectSpace
        project={PROJECT}
        targetConversationId="conv-t1"
        targetConversation={taskConv}
      />,
    );
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-t1');

    fireEvent.click(screen.getByTestId('jump-general'));
    // После применения localJump и setLocalJump(null) активным остаётся «Общий чат», отката на conv-t1 нет.
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-gen');
  });
});
