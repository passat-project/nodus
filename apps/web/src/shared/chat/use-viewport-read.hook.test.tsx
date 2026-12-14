// @vitest-environment jsdom
import { useRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { api } from '../api-client.js';
import { resetAttentionForTests, startAttentionTracking } from '../attention/attention-store.js';
import { registerModalLayer, resetModalLayersForTests } from '../attention/modal-layers.js';
import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import { chatKeys } from './chat-keys.js';
import { useFeedViewportRead } from './use-viewport-read.js';

vi.mock('../api-client.js', () => ({ api: vi.fn(async () => ({})) }));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => false }));

/**
 * Квитанции просмотров под моделью внимания (#770): квитанция уходит только
 * при активном пользователе и видимой поверхности; возврат фокуса дочитывает
 * видимое; накрытая поверхность молчит.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  private readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    MockIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as never);
  }

  disconnect(): void {}
}

const row: ChatMessage = {
  id: 'm1',
  conversationId: CONV,
  seq: 7,
  clientMessageId: 'c1',
  author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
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
  createdAt: '2026-11-11T09:00:00Z',
};

function mockVisibleRect(
  el: HTMLElement | null,
  rect: { bottom: number; width: number; height: number },
) {
  if (!el) return;
  el.getBoundingClientRect = () =>
    ({
      top: 0,
      left: 0,
      right: rect.width,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function Feed({ hiddenRect = false }: { hiddenRect?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  useFeedViewportRead(CONV, containerRef, [row]);
  return (
    <div
      ref={(el) => {
        containerRef.current = el;
        mockVisibleRect(
          el,
          hiddenRect
            ? { bottom: 0, width: 0, height: 0 }
            : { bottom: 400, width: 400, height: 400 },
        );
      }}
    >
      <div
        data-message-id="m1"
        ref={(el) =>
          mockVisibleRect(
            el,
            hiddenRect
              ? { bottom: 0, width: 0, height: 0 }
              : { bottom: 60, width: 320, height: 40 },
          )
        }
      >
        текст
      </div>
    </div>
  );
}

function renderFeed(visible = true, hiddenRect = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let surfaceVisible = visible;
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <SurfaceVisibilityProvider visible={surfaceVisible}>
        <Feed hiddenRect={hiddenRect} />
      </SurfaceVisibilityProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree());
  const unreadCount = (): number | undefined =>
    queryClient
      .getQueryData<{ items: { id: string; unreadCount: number }[] }>(chatKeys.conversations())
      ?.items.find((item) => item.id === CONV)?.unreadCount;
  return {
    show: () => {
      surfaceVisible = true;
      rerender(tree());
    },
    seedUnread: () => {
      queryClient.setQueryData(chatKeys.conversations(), {
        items: [{ id: CONV, type: 'direct', unreadCount: 8, snoozed: false }],
        nextCursor: null,
      });
    },
    unreadCount,
  };
}

function readCalls(): number[] {
  return vi
    .mocked(api)
    .mock.calls.filter(([path]) => String(path).endsWith('/read'))
    .map(([, options]) => (options?.body as { upToSeq: number }).upToSeq);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.mocked(api).mockResolvedValue({ upToSeq: 7, lastSeq: 9, unreadCount: 0 } as never);
  MockIntersectionObserver.instances = [];
  globalThis.IntersectionObserver =
    MockIntersectionObserver as unknown as typeof IntersectionObserver;
  resetAttentionForTests();
  startAttentionTracking();
  resetModalLayersForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetAttentionForTests();
  resetModalLayersForTests();
});

describe('useFeedViewportRead + внимание (#770)', () => {
  it('активный пользователь у видимой поверхности — квитанция уходит', () => {
    renderFeed();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([7]);
  });

  it('бездействие (нет ввода 30+ с) — квитанции нет; пассивный focus не читает, колесо/клик дочитывают (#1516)', () => {
    resetAttentionForTests({ lastInputAt: 0 });
    startAttentionTracking();
    renderFeed();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([]);

    // Пассивный focus (закрыли чужое окно поверх Nodus) не запускает прочтение.
    act(() => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([]);

    // Реальное действие (прокрутка колёсиком) включает userActive и дочитывает видимое.
    act(() => {
      window.dispatchEvent(new Event('wheel'));
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([7]);
  });

  it('скрытый контейнер с нулевой геометрией (display:none / width:0) не шлёт квитанцию (#1516)', () => {
    renderFeed(true, true);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([]);
  });

  it('накрытая поверхность не читает; вернулась на вид — дочитывает', () => {
    const feed = renderFeed(false);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([]);

    act(() => {
      feed.show();
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([7]);
  });

  it('«увидел и сразу свернул»: потеря внимания (blur) отменяет невыдержанный pending БЕЗ отправки (#1516)', () => {
    renderFeed(); // наблюдение случилось, таймер 500 мс ещё не истёк
    expect(readCalls()).toEqual([]);
    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(1_000);
    });
    // Клик на крестик / Alt+Tab / сворачивание до 500 мс не создаёт фантомного прочтения.
    expect(readCalls()).toEqual([]);
  });

  it('модальный слой над лентой — не читает; закрыли — дочитывает видимое (#809)', () => {
    const releaseLayer = registerModalLayer(document.createElement('div'));
    renderFeed();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([]);

    act(() => {
      releaseLayer();
    });
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(readCalls()).toEqual([7]);
  });

  /** Ответ сервера — точный остаток непрочитанного (#1127): клиент применяет
   *  его к кэшу, слепого нуля больше нет; отказ возвращается по паузе. */
  it('ответ сервера несёт остаток непрочитанного — в кэш ложится он, а не ноль (#1127)', async () => {
    const feed = renderFeed();
    feed.seedUnread();
    vi.mocked(api).mockResolvedValue({ upToSeq: 7, lastSeq: 9, unreadCount: 3 } as never);

    await act(async () => {
      vi.advanceTimersByTime(600);
    });

    expect(readCalls()).toEqual([7]);
    expect(feed.unreadCount()).toBe(3);
  });

  it('отказ сервера: квитанция возвращается через секунду, счётчик не зависает (#1127)', async () => {
    const feed = renderFeed();
    feed.seedUnread();
    vi.mocked(api).mockRejectedValueOnce(new Error('network') as never);

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([7]);
    expect(feed.unreadCount()).toBe(8); // сервер не подтвердил — число не выдумываем

    await act(async () => {
      vi.advanceTimersByTime(1_200);
    });
    expect(readCalls()).toEqual([7, 7]); // повтор по паузе (с учётом ±20% джиттера) — без нового прокрута
    expect(feed.unreadCount()).toBe(0);
  });

  it('перманентный 403/404 не запускает бесконечные ретраи квитанции (#1516)', async () => {
    const feed = renderFeed();
    feed.seedUnread();
    vi.mocked(api).mockRejectedValueOnce(
      Object.assign(new Error('Forbidden'), { status: 403 }) as never,
    );

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(readCalls()).toEqual([7]);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(readCalls()).toEqual([7]);
  });
});
