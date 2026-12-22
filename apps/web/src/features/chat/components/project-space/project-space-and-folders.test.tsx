// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
  type NodeKind,
  type ProjectMessengerItem,
  type ProjectNode,
  type ProjectNodeSummaryItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openCard: vi.fn(),
  sendFirstMutate: vi.fn(),
  followMutate: vi.fn(),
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
          unread: { ...EMPTY_UNREAD_BUCKETS, normal: 2 },
          lastActivityAt: null,
          messageCount: 0,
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
  useSendFirstNodeMessage: () => ({ mutate: mocks.sendFirstMutate, isPending: false }),
  useFollowConversation: () => ({ mutate: mocks.followMutate, isPending: false }),
  useProjectFeed: () => ({ data: { pages: [{ items: [], nextCursor: null }] }, isLoading: false }),
  useProjectSpaceSummary: () => ({
    data: {
      tasksUnread: { ...EMPTY_UNREAD_BUCKETS, normal: 1 },
      lettersUnread: { ...EMPTY_UNREAD_BUCKETS },
      hasLetters: true,
      membersCount: 4,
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
  useConversationById: () => ({ data: null }),
}));
vi.mock('../../../../shared/chat/channel-view.js', () => ({
  ChannelView: ({ conversationId, header }: { conversationId: string; header?: ReactNode }) => (
    <div>
      {header}
      <div data-testid="channel-view">{conversationId}</div>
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
  ProjectSidePanel: ({ open, view }: { open: boolean; view: string }) => (
    <div data-testid="side-panel">{open ? `open:${view}` : 'closed'}</div>
  ),
}));
vi.mock('../../../../shared/chat/chat-composer.js', () => ({
  ChatComposer: ({
    onSubmit,
  }: {
    onSubmit: (p: { text: string; textFormat: 'plain' }) => void;
  }) => (
    <button type="button" onClick={() => onSubmit({ text: 'Привет папке', textFormat: 'plain' })}>
      submit-lazy
    </button>
  ),
}));

import { ProjectFolderChatTree } from './project-folder-chat-tree.js';
import { ProjectFoldersTab } from './project-folders-tab.js';
import { ProjectSpace } from './project-space.js';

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
});

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

describe('ProjectSpace, ProjectFoldersTab & ProjectFolderChatTree (#456)', () => {
  it('ProjectSpace: переключает вкладки Лента/Канал/Общий чат/Папки и скрывает Папки без папок', () => {
    const project: ProjectMessengerItem = {
      id: 'p-1',
      name: 'Завод',
      code: 'З-1',
      color: 'blue',
      icon: 'file-text',
      closed: true,
      hasFolders: true,
      pinned: false,
      muted: false,
      unread: { ...EMPTY_UNREAD_BUCKETS },
      lastActivityAt: null,
      lastPreview: null,
    };
    wrap(<ProjectSpace project={project} onBackToList={vi.fn()} />);

    fireEvent.click(screen.getByText('toggle-side'));
    expect(screen.getByTestId('side-panel').textContent).toBe('open:files');

    fireEvent.click(screen.getByRole('tab', { name: /Канал/ }));
    expect(screen.getByTestId('channel-view').textContent).toBe('conv-ch');

    fireEvent.click(screen.getByRole('tab', { name: /Общий чат/ }));
    expect(screen.getByTestId('conv-pane').textContent).toBe('conv-gen');

    fireEvent.click(screen.getByRole('tab', { name: /Папки/ }));
    expect(screen.getByRole('tree')).toBeTruthy();

    expect(screen.getByRole('tab', { name: /Задачи/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Письма/ })).toBeTruthy();

    cleanup();
    wrap(<ProjectSpace project={{ ...project, hasFolders: false }} />);
    expect(screen.queryByRole('tab', { name: /Папки/ })).toBeNull();

    cleanup();
    wrap(
      <ProjectSpace
        project={{
          ...project,
          id: NO_PROJECT_SPACE_ID,
          virtual: 'no_project',
          name: 'Другие задачи и письма',
        }}
      />,
    );
    expect(screen.queryByRole('tab', { name: /Канал/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Общий чат/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /Лента/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Задачи/ })).toBeTruthy();
  });

  it('ProjectFoldersTab & ProjectFolderChatTree: дерево, ленивое 1-е сообщение, Следить и закрытие', () => {
    mocks.kinds = [
      {
        id: 'k-1',
        name: 'Раздел',
        icon: 'folder',
        color: 'blue',
        archivedAt: null,
      } as unknown as NodeKind,
    ];
    mocks.nodes = [
      {
        id: 'n-1',
        projectId: 'p-1',
        parentId: null,
        kindId: 'k-1',
        name: 'Раздел АР',
        displayTitle: 'Раздел АР',
        code: 'АР',
        sortOrder: 'a',
      } as unknown as ProjectNode,
      {
        id: 'n-2',
        projectId: 'p-1',
        parentId: 'n-1',
        kindId: 'k-1',
        name: 'Подраздел 1',
        displayTitle: 'Подраздел 1',
        code: null,
        sortOrder: 'b',
      } as unknown as ProjectNode,
    ];

    mocks.nodeConv = null;
    wrap(<ProjectFoldersTab projectId="p-1" header={<div>tabs</div>} />);
    fireEvent.click(screen.getByText('Раздел АР'));
    fireEvent.click(screen.getByText('submit-lazy'));
    expect(mocks.sendFirstMutate).toHaveBeenCalledWith(
      { text: 'Привет папке', textFormat: 'plain' },
      expect.any(Object),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    cleanup();
    const summaryMap = new Map<string, ProjectNodeSummaryItem>([
      [
        'n-1',
        {
          nodeId: 'n-1',
          conversationId: 'conv-n1',
          following: true,
          unread: { ...EMPTY_UNREAD_BUCKETS, normal: 1 },
          lastActivityAt: null,
          messageCount: 0,
        },
      ],
    ]);
    const onSelectNode = vi.fn();
    wrap(
      <ProjectFolderChatTree
        nodes={mocks.nodes}
        kinds={mocks.kinds}
        summaryByNodeId={summaryMap}
        selectedNodeId="n-1"
        onSelectNode={onSelectNode}
      />,
    );
    fireEvent.click(screen.getByText('Подраздел 1'));
    expect(onSelectNode).toHaveBeenCalledWith('n-2');
  });
});
