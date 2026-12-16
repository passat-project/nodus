// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api-client.js';
import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import { chatKeys } from './chat-keys.js';
import type { HistoryPage } from './feed-merge.js';
import { useFlashStore, useJumpStore } from './jump-store.js';
import { JumpResponder } from './use-jump-responder.js';
import { fastJumpToMessage, revealMessage } from './scroll-jump.js';
import type { FeedWindowApi } from './use-feed-window.js';

vi.mock('../api-client.js', () => ({ api: vi.fn() }));
vi.mock('./scroll-jump.js', () => ({
  revealMessage: vi.fn(),
  fastJumpToMessage: vi.fn(),
}));

/**
 * Бэкфилл прыжка (#307): цель старее загруженного окна — резидент догружает
 * историю страницу за страницей (эффект перезапускается на выросшем кэше),
 * найдя цель — reveal+вспышка+consume; исчерпание — тост «не найдено».
 */

const CONV = '11111111-1111-4111-8111-111111111111';

const m = (id: string, seq: number) => ({
  id,
  conversationId: CONV,
  seq,
  clientMessageId: id,
  author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
  text: `текст ${id}`,
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-10-07T10:00:00Z',
});

function mount(
  client: QueryClient,
  viewport: HTMLElement,
  itemCount: number,
  feedWindow?: FeedWindowApi,
) {
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(JumpResponder, {
        conversationId: CONV,
        threadRootId: null,
        itemCount,
        containerRef: { current: viewport },
        feedWindow,
      }) as ReactNode,
    ),
  );
}

describe('useJumpResponder — бэкфилл истории (#307)', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
    vi.mocked(revealMessage).mockReset();
    vi.mocked(fastJumpToMessage).mockReset();
    useJumpStore.setState({ target: null });
    useFlashStore.setState({ messageId: null });
  });
  afterEach(() => {
    // Явный клин: автоклиана RTL нет (vitest без globals) — без него деревья
    // прошлых тестов остаются смонтированными и их резиденты едят target.
    cleanup();
    document.body.innerHTML = '';
  });

  it('цель старее окна: догружает страницу, на выросшем кэше — reveal+вспышка', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('new', 100)],
      nextCursor: 'cur-99',
    });
    vi.mocked(api).mockResolvedValue({ items: [m('old-target', 40)], nextCursor: null });

    const viewport = document.createElement('div');
    document.body.append(viewport);
    mount(client, viewport, 1);
    act(() => {
      useJumpStore.getState().request(CONV, 'old-target', null);
    });
    // Бэкфилл пошёл; лента «отрендерила» выросший кэш — цель появилась в DOM.
    await act(async () => {
      await vi.waitFor(() =>
        expect(client.getQueryData<HistoryPage>(chatKeys.messages(CONV))?.items).toHaveLength(2),
      );
      const el = document.createElement('div');
      el.dataset.messageId = 'old-target';
      viewport.append(el);
    });
    // Перезапуск эффекта имитируется сменой itemCount (лента перерисовалась).
    mount(client, viewport, 2);

    await vi.waitFor(() => expect(revealMessage).toHaveBeenCalled());
    expect(useFlashStore.getState().messageId).toBe('old-target');
    expect(useJumpStore.getState().target).toBeNull();
    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain('cursor=cur-99');
  });

  it('цель в ленте (в окне или вне окна DOM, #1134): единый Telegram-перелёт fastJumpToMessage + вспышка, без бэкфилла', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('far-target', 40), m('new', 100)],
      nextCursor: 'cur-39',
    });
    const viewport = document.createElement('div');
    document.body.append(viewport);
    const feedWindow: FeedWindowApi = {
      reveal: vi.fn(() => false),
      revealTail: vi.fn(() => true),
      restore: vi.fn(() => false),
      mountAround: vi.fn(() => true),
      isTailMounted: vi.fn(() => true),
      scrollTarget: vi.fn(() => 5200),
      afterScroll: vi.fn(),
    };
    vi.mocked(fastJumpToMessage).mockReturnValue(true);
    mount(client, viewport, 2, feedWindow);
    act(() => {
      useJumpStore.getState().request(CONV, 'far-target', null);
    });

    await vi.waitFor(() => expect(fastJumpToMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api)).not.toHaveBeenCalled();
    expect(useJumpStore.getState().target).toBeNull();
    const [container, messageId, win, options] = vi.mocked(fastJumpToMessage).mock.calls[0]!;
    expect(container).toBe(viewport);
    expect(messageId).toBe('far-target');
    expect(win).toBe(feedWindow);
    expect(options).toMatchObject({ align: 'center', skipIfVisible: true });
    expect(useFlashStore.getState().messageId).toBeNull(); // вспышка — по посадке
    options.onDone?.();
    expect(useFlashStore.getState().messageId).toBe('far-target');
  });

  it('цели нет в ленте (fastJumpToMessage → false) — её ищет тихий пакетный бэкфилл по 100 сообщений', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('new', 300)],
      nextCursor: 'cur-299',
    });
    vi.mocked(api)
      .mockResolvedValueOnce({ items: [m('mid', 200)], nextCursor: 'cur-199' })
      .mockResolvedValueOnce({ items: [m('old-target', 100)], nextCursor: null });
    vi.mocked(fastJumpToMessage).mockReturnValueOnce(false).mockReturnValueOnce(true);

    const viewport = document.createElement('div');
    document.body.append(viewport);
    const feedWindow: FeedWindowApi = {
      reveal: () => false,
      revealTail: () => false,
      restore: () => false,
      mountAround: () => false,
      isTailMounted: () => true,
      scrollTarget: () => null,
      afterScroll: () => undefined,
    };
    mount(client, viewport, 1, feedWindow);
    act(() => {
      useJumpStore.getState().request(CONV, 'old-target', null);
    });

    await vi.waitFor(() =>
      expect(
        client.getQueryData<HistoryPage>(chatKeys.messages(CONV))?.items.map((x) => x.id),
      ).toEqual(['old-target', 'mid', 'new']),
    );
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain('limit=100');
    // Эффект перезапускается на выросшем itemCount и стартует плавный перелёт.
    mount(client, viewport, 3, feedWindow);
    await vi.waitFor(() => expect(fastJumpToMessage).toHaveBeenCalledTimes(2));
    expect(useJumpStore.getState().target).toBeNull();
  });

  it('исчерпание истории без цели — тост «не найдено» и consume', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('new', 100)],
      nextCursor: 'cur-99',
    });
    // Страница пуста и границы больше нет — расти кэшу нечем.
    vi.mocked(api).mockResolvedValue({ items: [], nextCursor: null });

    const viewport = document.createElement('div');
    document.body.append(viewport);
    mount(client, viewport, 1);
    act(() => {
      useJumpStore.getState().request(CONV, 'missing', null);
    });

    await vi.waitFor(() => expect(useJumpStore.getState().target).toBeNull());
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  });

  it('скрытая поверхность (под слайдером) НЕ потребляет JumpTarget, пока не станет видимой (#1264)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewport = document.createElement('div');
    const el = document.createElement('div');
    el.dataset.messageId = 'msg-1';
    viewport.append(el);
    document.body.append(viewport);

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SurfaceVisibilityProvider visible={false}>
          <JumpResponder
            conversationId={CONV}
            threadRootId={null}
            itemCount={1}
            containerRef={{ current: viewport }}
          />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );

    act(() => {
      useJumpStore.getState().request(CONV, 'msg-1', null);
    });

    // Скрытый под слайдером /chat не трогает JumpTarget — карточка мессенджера сверху сможет его выполнить.
    expect(revealMessage).not.toHaveBeenCalled();
    expect(useJumpStore.getState().target?.messageId).toBe('msg-1');

    // Как только поверхность становится видимой, прыжок выполняется и потребляется.
    rerender(
      <QueryClientProvider client={client}>
        <SurfaceVisibilityProvider visible>
          <JumpResponder
            conversationId={CONV}
            threadRootId={null}
            itemCount={1}
            containerRef={{ current: viewport }}
          />
        </SurfaceVisibilityProvider>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(revealMessage).toHaveBeenCalledTimes(1));
    expect(useJumpStore.getState().target).toBeNull();
  });

  it('paused=true приостанавливает потребление JumpTarget на время якорной фазы открытия (#1611)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewport = document.createElement('div');
    const el = document.createElement('div');
    el.dataset.messageId = 'msg-fresh';
    viewport.append(el);
    document.body.append(viewport);

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <JumpResponder
          conversationId={CONV}
          threadRootId={null}
          itemCount={1}
          containerRef={{ current: viewport }}
          paused
        />
      </QueryClientProvider>,
    );

    act(() => {
      useJumpStore.getState().request(CONV, 'msg-fresh', null);
    });

    expect(revealMessage).not.toHaveBeenCalled();
    expect(useJumpStore.getState().target?.messageId).toBe('msg-fresh');

    rerender(
      <QueryClientProvider client={client}>
        <JumpResponder
          conversationId={CONV}
          threadRootId={null}
          itemCount={1}
          containerRef={{ current: viewport }}
          paused={false}
        />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(revealMessage).toHaveBeenCalledTimes(1));
    expect(useJumpStore.getState().target).toBeNull();
  });
});
