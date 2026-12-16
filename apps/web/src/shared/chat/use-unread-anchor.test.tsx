// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { UnreadAnchor } from './use-unread-anchor.js';
import { scrollMessageIntoView } from './scroll-jump.js';
import { useFlashStore, useJumpStore } from './jump-store.js';
import type { FeedWindowApi } from './use-feed-window.js';

vi.mock('./scroll-jump.js', () => ({ scrollMessageIntoView: vi.fn() }));

/** Регресс #880: якорь открытия фиксируется только по ГОТОВЫМ данным.
 * Устаревший кэш (isLoading=false, isFetching=true) не содержит нового
 * сообщения — прежняя фиксация на нём теряла якорь, и клик по попапу не
 * докручивал ленту к непрочитанному. */
const msg = (id: string, seq: number): ChatMessage =>
  ({
    id,
    conversationId: 'c1',
    seq,
    clientMessageId: `client-${id}`,
    author: { id: 'u1', displayName: 'u1', avatarUrl: null },
    text: 'текст',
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
    createdAt: '2026-11-16T09:00:00Z',
  }) as ChatMessage;

function viewportWith(ids: string[]): { current: HTMLElement } {
  const el = document.createElement('div');
  for (const id of ids) {
    const row = document.createElement('div');
    row.setAttribute('data-message-id', id);
    el.appendChild(row);
  }
  return { current: el };
}

/** Механика окна ленты: окно монтируется к цели через restore/reveal. */
function windowWith(rows: Record<string, HTMLElement>): FeedWindowApi & {
  reveal: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
} {
  const reveal = vi.fn((messageId: string, onReady: (row: HTMLElement) => void) => {
    const row = rows[messageId];
    if (!row) return false;
    queueMicrotask(() => onReady(row));
    return true;
  });
  const restore = vi.fn((messageId: string, onReady: (row: HTMLElement) => void) => {
    const row = rows[messageId];
    if (!row) return false;
    queueMicrotask(() => onReady(row));
    return true;
  });
  return {
    reveal,
    revealTail: () => false,
    restore,
    mountAround: () => false,
    isTailMounted: () => true,
    scrollTarget: () => null,
    afterScroll: () => undefined,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UnreadAnchor: фиксация по готовым данным (#880)', () => {
  it('не фиксируется на устаревшем кэше, пока идёт рефеч (isFetching)', () => {
    const onAnchored = vi.fn();
    const items = [msg('m1', 1), msg('m2', 2)];
    const viewportRef = viewportWith(['m1', 'm2']);
    const feedWindow = windowWith({});
    const { rerender } = render(
      <UnreadAnchor
        items={items}
        isLoading={false}
        isFetching={true}
        anchorSeq={2}
        jump={null}
        viewportRef={viewportRef}
        feedWindow={feedWindow}
        onAnchored={onAnchored}
      />,
    );
    // Новое сообщение (seq 3) ещё не приехало — якорь взведён, не снят.
    expect(onAnchored).not.toHaveBeenCalled();
    expect(scrollMessageIntoView).not.toHaveBeenCalled();

    // Рефеч завершился, новое непрочитанное в окне — якорь скроллит к нему.
    const fresh = [...items, msg('m3', 3)];
    const live = viewportWith(['m1', 'm2', 'm3']);
    rerender(
      <UnreadAnchor
        items={fresh}
        isLoading={false}
        isFetching={false}
        anchorSeq={2}
        jump={null}
        viewportRef={live}
        feedWindow={windowWith({})}
        onAnchored={onAnchored}
      />,
    );
    expect(onAnchored).toHaveBeenCalledTimes(1);
    expect(scrollMessageIntoView).toHaveBeenCalledTimes(1);
    // Цель — РЕЗОЛВЕР, не узел: за время доводки окно ленты может пересоздать
    // строку; захваченный узел «отсыхает» (rect → 0), и доводка тянула ленту
    // к началу истории по 198 px за кадр (трасса на Chromium 156).
    const resolve = vi.mocked(scrollMessageIntoView).mock.calls[0]![0] as () => HTMLElement | null;
    expect(resolve()?.getAttribute('data-message-id')).toBe('m3');
    live.current.querySelector('[data-message-id="m3"]')?.remove();
    expect(resolve()).toBeNull();
  });

  it('без непрочитанных снимает блокировку сразу по готовым данным', () => {
    const onAnchored = vi.fn();
    render(
      <UnreadAnchor
        items={[msg('m1', 1)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={null}
        jump={null}
        viewportRef={viewportWith(['m1'])}
        feedWindow={windowWith({})}
        onAnchored={onAnchored}
      />,
    );
    expect(onAnchored).toHaveBeenCalledTimes(1);
    expect(scrollMessageIntoView).not.toHaveBeenCalled();
  });
});

describe('UnreadAnchor: цель вне окна ленты (#1134)', () => {
  it('первое непрочитанное вне окна — окно монтируется к цели через reveal, скролл по резолверу', async () => {
    const onAnchored = vi.fn();
    const row = document.createElement('div');
    row.setAttribute('data-message-id', 'm2');
    const viewportRef = viewportWith(['m3', 'm4']);
    const feedWindow = windowWith({ m2: row });

    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2), msg('m3', 3), msg('m4', 4)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={1}
        jump={null}
        viewportRef={viewportRef}
        feedWindow={feedWindow}
        onAnchored={onAnchored}
      />,
    );

    expect(feedWindow.reveal).toHaveBeenCalledTimes(1);
    expect(feedWindow.reveal.mock.calls[0]![0]).toBe('m2');
    viewportRef.current.appendChild(row);
    await Promise.resolve();
    expect(scrollMessageIntoView).toHaveBeenCalledTimes(1);
    const [target, container, options] = vi.mocked(scrollMessageIntoView).mock.calls[0]!;
    expect(typeof target).toBe('function');
    expect((target as () => HTMLElement | null)()).toBe(row);
    expect(container).toBe(viewportRef.current);
    expect(options).toEqual(
      expect.objectContaining({
        align: 'start',
        margin: 112,
        afterScroll: expect.any(Function),
        resolveScrollTop: expect.any(Function),
      }),
    );
    expect(onAnchored).toHaveBeenCalledTimes(1);
  });

  it('jump-цель вне окна — окно к цели через reveal, запрос израсходован и строка вспыхнула', async () => {
    const consume = vi.spyOn(useJumpStore.getState(), 'consume');
    const flash = vi.spyOn(useFlashStore.getState(), 'flash');
    const row = document.createElement('div');
    row.setAttribute('data-message-id', 'm2');
    const feedWindow = windowWith({ m2: row });

    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2), msg('m3', 3)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={null}
        jump={{ messageId: 'm2', nonce: 7 }}
        viewportRef={viewportWith(['m3'])}
        feedWindow={feedWindow}
        onAnchored={vi.fn()}
      />,
    );

    expect(feedWindow.reveal.mock.calls[0]![0]).toBe('m2');
    await Promise.resolve();
    expect(scrollMessageIntoView).toHaveBeenCalledTimes(1);
    expect(vi.mocked(scrollMessageIntoView).mock.calls[0]![2]).toEqual({
      align: 'center',
      afterScroll: expect.any(Function),
    });
    expect(consume).toHaveBeenCalledWith(7);
    expect(flash).toHaveBeenCalledWith('m2');
  });

  it('строки цели нет ни в DOM, ни в окне ленты — окно молчит, лента остаётся на низу', () => {
    const feedWindow = windowWith({});
    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2), msg('m3', 3)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={1}
        jump={null}
        viewportRef={viewportWith(['m3'])}
        feedWindow={feedWindow}
        onAnchored={vi.fn()}
      />,
    );
    expect(feedWindow.reveal).toHaveBeenCalledTimes(1);
    expect(scrollMessageIntoView).not.toHaveBeenCalled();
  });

  it('пограничная пачка непрочитанных помещается ниже DayBubble (#1611): resolveScrollTop возвращает точное дно и синхронизирует feedWindow вне CommitContext', async () => {
    const onAnchored = vi.fn();
    const afterScroll = vi.fn();
    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 700, configurable: true });
    Object.defineProperty(viewport, 'scrollTop', { value: 1200, writable: true });
    viewport.getBoundingClientRect = () =>
      ({ top: 0, bottom: 700, height: 700, left: 0, right: 400, width: 400 }) as DOMRect;

    const divider = document.createElement('div');
    divider.setAttribute('data-divider-for', 'm2');
    // contentTop = 1405 → хвост 595 px: между 700-126=574 и 700-44=656
    divider.getBoundingClientRect = () =>
      ({
        top: 1405 - 1200,
        bottom: 1436 - 1200,
        height: 31,
        left: 0,
        right: 400,
        width: 400,
      }) as DOMRect;
    viewport.appendChild(divider);

    const feedWindow: FeedWindowApi = {
      ...windowWith({}),
      afterScroll,
    };

    render(
      <UnreadAnchor
        items={[msg('m1', 1), msg('m2', 2), msg('m3', 3)]}
        isLoading={false}
        isFetching={false}
        anchorSeq={1}
        jump={null}
        viewportRef={{ current: viewport }}
        feedWindow={feedWindow}
        onAnchored={onAnchored}
      />,
    );

    expect(scrollMessageIntoView).toHaveBeenCalledTimes(1);
    const [, container, options] = vi.mocked(scrollMessageIntoView).mock.calls[0]!;
    expect(container).toBe(viewport);
    expect(options.resolveScrollTop?.(divider, viewport)).toBe(1300);
    // `afterScroll` откладывается в microtask, чтобы не вызывать `flushSync` внутри CommitContext React 19.
    options.afterScroll?.();
    expect(afterScroll).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(afterScroll).toHaveBeenCalledTimes(1);
    expect(onAnchored).toHaveBeenCalledTimes(1);
  });
});
