// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, ui, type ProjectFeedCard } from '@nodus/contracts';

const feedState = vi.hoisted(() => ({
  cards: [] as ProjectFeedCard[],
}));

vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  useProjectFeed: () => ({
    data: { pages: [{ items: feedState.cards, nextCursor: null }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

vi.mock('../../../../shared/chat/use-viewport-read.js', () => ({
  useFeedViewportRead: () => undefined,
}));

import { ProjectFeed } from './project-feed.js';

function makeCard(unread: ProjectFeedCard['unread']): ProjectFeedCard {
  return {
    id: 'c-1',
    kind: 'task',
    conversationId: 'conv-1',
    title: 'Задача с тихой точкой',
    entityId: 'task-1',
    entityNumber: '№42',
    entityStatus: 'В работе',
    entityClosed: false,
    rootMessageId: null,
    rootSeq: null,
    at: '2026-12-23T09:00:00.000Z',
    isMember: true,
    canJoin: false,
    following: true,
    unread,
    hiddenCount: 0,
    totalRepliesCount: 1,
    participants: [{ id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null }],
    previewMessages: [
      {
        id: 'm-1',
        seq: 1,
        author: { id: 'u-1', displayName: 'Алиса Иванова', avatarUrl: null },
        text: 'Сообщение',
        createdAt: '2026-12-23T09:00:00.000Z',
        hasAttachments: false,
        urgent: false,
      },
    ],
  };
}

function renderFeed() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProjectFeed
        projectId="p-1"
        channelConversationId="ch-1"
        activeCardId={null}
        onToggleDiscussion={vi.fn()}
        onOpenDiscussion={vi.fn()}
        onSwitchTab={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('ProjectFeed: кнопка перехода к непрочитанному', () => {
  it('показывает увеличенную контрастную кнопку и счётчик даже для тихой точки (quiet)', () => {
    feedState.cards = [makeCard({ ...EMPTY_UNREAD_BUCKETS, quiet: 2 })];
    renderFeed();
    const btn = screen.getByRole('button', { name: ui.chat.projectSpace.feedScrollToUnread });
    expect(btn.className).toContain('size-[44px]');
    expect(btn.className).toContain('bg-surface-raised');
    expect(btn.querySelector('[data-slot="feed-unread-badge"]')?.textContent).toBe('1');
    expect(btn.querySelector('[data-slot="count-badge"]')?.className).toContain('bg-badge-muted');
  });

  it('для срочной карточки (urgent) показывает молнию вместе со счётчиком primary', () => {
    feedState.cards = [makeCard({ ...EMPTY_UNREAD_BUCKETS, urgent: 1 })];
    renderFeed();
    const btn = screen.getByRole('button', { name: ui.chat.projectSpace.urgentUnreadHint });
    expect(btn.getAttribute('data-mode')).toBe('urgent-feed');
    expect(btn.querySelector('[data-slot="feed-unread-badge"]')?.textContent).toBe('1');
    expect(btn.querySelector('[data-slot="count-badge"]')?.className).toContain('bg-primary');
  });

  it('без непрочитанных при открутке вверх показывает кнопку «К последним» без счётчика', async () => {
    feedState.cards = [makeCard({ ...EMPTY_UNREAD_BUCKETS })];
    const { container } = renderFeed();
    const viewport = container.querySelector<HTMLDivElement>('.overflow-y-auto')!;
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.feedScrollToBottom }),
    ).toBeNull();

    Object.defineProperty(viewport, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', {
      value: 200,
      writable: true,
      configurable: true,
    });
    viewport.scrollTo = vi.fn();

    fireEvent.scroll(viewport);
    const btn = await waitFor(() =>
      screen.getByRole('button', { name: ui.chat.projectSpace.feedScrollToBottom }),
    );
    expect(btn.getAttribute('data-mode')).toBe('scroll-bottom');
    expect(btn.querySelector('[data-slot="feed-unread-badge"]')).toBeNull();
    fireEvent.click(btn);
    expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
  });

  it('пересчитывает видимость кнопки «К последним» при изменении размера через ResizeObserver', async () => {
    const roCallbacks: Array<() => void> = [];
    const disconnect = vi.fn();
    const OrigRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    } as unknown as typeof ResizeObserver;
    try {
      feedState.cards = [makeCard({ ...EMPTY_UNREAD_BUCKETS })];
      const { container, unmount } = renderFeed();
      const viewport = container.querySelector<HTMLDivElement>('.overflow-y-auto')!;
      let clientHeight = 400;
      Object.defineProperty(viewport, 'scrollHeight', { value: 1000, configurable: true });
      Object.defineProperty(viewport, 'clientHeight', {
        get: () => clientHeight,
        configurable: true,
      });
      Object.defineProperty(viewport, 'scrollTop', {
        value: 350,
        writable: true,
        configurable: true,
      });

      // Изначально distFromBottom = 250 > 200 — кнопка появляется по ресайзу без scroll
      // (последний наблюдатель принадлежит ProjectFeed.scheduleSync).
      expect(roCallbacks.length).toBeGreaterThan(0);
      roCallbacks[roCallbacks.length - 1]();
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: ui.chat.projectSpace.feedScrollToBottom }),
        ).toBeTruthy();
      });

      // Расширение окна: distFromBottom = 150 <= 200 — кнопка исчезает без scroll.
      clientHeight = 500;
      roCallbacks[roCallbacks.length - 1]();
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: ui.chat.projectSpace.feedScrollToBottom }),
        ).toBeNull();
      });

      unmount();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = OrigRO;
    }
  });
});
