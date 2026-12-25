// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, ui, type ProjectMessengerItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({ hostW: 1400, mobile: false }));

vi.mock('../../../../shared/ui/use-element-fits.js', () => ({
  useElementFits: (_ref: unknown, fits: (width: number) => boolean) => fits(h.hostW),
}));
vi.mock('../../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.mobile,
  isMobileViewport: () => h.mobile,
}));
vi.mock('../../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../../shared/api/project-structure.js', () => ({
  useProjectStructure: () => ({ data: { nodes: [], kinds: [] }, isLoading: false }),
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
  useProjectNodesSummary: () => ({ data: { items: [] } }),
  useProjectNodeConversation: () => ({ data: undefined }),
  useSendFirstNodeMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useFollowConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useProjectFeed: () => ({ data: { pages: [{ items: [], nextCursor: null }] }, isLoading: false }),
  useProjectSpaceSummary: () => ({
    data: {
      tasksUnread: { ...EMPTY_UNREAD_BUCKETS },
      lettersUnread: { ...EMPTY_UNREAD_BUCKETS },
      hasLetters: false,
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
  useConversationById: () => ({ data: null }),
}));
vi.mock('../../../../shared/chat/channel-view.js', () => ({
  ChannelView: ({
    conversationId,
    threadRootId,
    onOpenThread,
    header,
  }: {
    conversationId: string;
    threadRootId: string | null;
    onOpenThread: (rootId: string) => void;
    header?: ReactNode;
  }) => (
    <div>
      {header}
      <div data-testid="channel-view" data-thread={threadRootId ?? ''}>
        {conversationId}
        <button type="button" data-testid="open-thread" onClick={() => onOpenThread('root-1')} />
      </div>
    </div>
  ),
}));
vi.mock('../../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: () => <div data-testid="conv-pane" />,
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
vi.mock('./project-side-panel.js', () => ({
  PROJECT_PANEL_W: 375,
  ProjectSidePanel: ({
    open,
    view,
    instantClose,
  }: {
    open: boolean;
    view: string;
    instantClose?: boolean;
  }) => (
    <div
      data-testid="side-panel"
      data-open={String(open)}
      data-view={view}
      data-instant={String(Boolean(instantClose))}
    />
  ),
}));
vi.mock('./mobile-project-space-body.js', () => ({
  MobileProjectSpaceBody: ({
    channelThreadId,
    onChannelThreadChange,
  }: {
    channelThreadId: string | null;
    onChannelThreadChange: (threadId: string | null) => void;
  }) => (
    <div data-testid="mobile-body" data-thread={channelThreadId ?? ''}>
      <button
        type="button"
        data-testid="mobile-open-thread"
        onClick={() => onChannelThreadChange('root-1')}
      />
    </div>
  ),
}));

import { ProjectSpace } from './project-space.js';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

beforeEach(() => {
  h.hostW = 1400;
  h.mobile = false;
});

afterEach(() => {
  cleanup();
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

function renderSpace(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const tree = (client: QueryClient) => (
    <QueryClientProvider client={client}>
      <ProjectSpace project={PROJECT} />
    </QueryClientProvider>
  );
  const view = render(tree(qc));
  return { view, tree, qc };
}

function openChannel() {
  fireEvent.click(screen.getByRole('tab', { name: /Канал/ }));
}

function panelState() {
  const panel = screen.getByTestId('side-panel');
  return {
    open: panel.getAttribute('data-open') === 'true',
    view: panel.getAttribute('data-view'),
    instant: panel.getAttribute('data-instant') === 'true',
  };
}

function threadId() {
  return screen.getByTestId('channel-view').getAttribute('data-thread');
}

describe('ProjectSpace — тред канала и панель «О проекте» (#1842)', () => {
  it('широкий хост: тред и панель открыты одновременно', () => {
    h.hostW = 1400;
    renderSpace();
    openChannel();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));

    expect(threadId()).toBe('root-1');
    expect(panelState()).toMatchObject({ open: true, view: 'files' });
  });

  it('средний хост: открытие панели закрывает тред', () => {
    h.hostW = 1000;
    renderSpace();
    openChannel();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));

    expect(panelState()).toMatchObject({ open: true, view: 'files' });
    expect(threadId()).toBe('');
  });

  it('средний хост: открытие треда закрывает панель мгновенно', () => {
    h.hostW = 1000;
    renderSpace();
    openChannel();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));
    fireEvent.click(screen.getByTestId('open-thread'));

    expect(panelState()).toMatchObject({ open: false, instant: true });
    expect(threadId()).toBe('root-1');
  });

  it('поиск по проекту подчиняется тому же правилу', () => {
    h.hostW = 1000;
    renderSpace();
    openChannel();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.projectSpace.searchInProjectHint }));

    expect(panelState()).toMatchObject({ open: true, view: 'search' });
    expect(threadId()).toBe('');
  });

  it('сужение окна закрывает тред, оставляя панель', () => {
    h.hostW = 1400;
    const { view, tree, qc } = renderSpace();
    openChannel();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));
    expect(threadId()).toBe('root-1');

    h.hostW = 1000;
    view.rerender(tree(qc));

    expect(panelState()).toMatchObject({ open: true, view: 'files' });
    expect(threadId()).toBe('');
  });

  it('мобильный оверлей не подчиняется правилу ширины', () => {
    h.hostW = 1000;
    h.mobile = true;
    renderSpace();
    fireEvent.click(screen.getByTestId('mobile-open-thread'));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));

    expect(panelState()).toMatchObject({ open: true });
    expect(screen.getByTestId('mobile-body').getAttribute('data-thread')).toBe('root-1');
  });
});
