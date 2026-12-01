// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { useConversationMessages } from './chat-queries.js';
import { ensureOlderPage } from './messages-history.js';
import {
  FeedPositionAnchor,
  feedPositionOf,
  resolveFeedPosition,
  useFeedPositionGate,
  useFeedPositionMemory,
} from './feed-position.js';
import { feedPositionFor, useFeedPositionStore } from './feed-position-store.js';
import type { FeedWindowApi } from './use-feed-window.js';

vi.mock('./chat-queries.js', () => ({ useConversationMessages: vi.fn() }));
vi.mock('./messages-history.js', () => ({ ensureOlderPage: vi.fn() }));

const USER = 'u1';
const SCOPE = 'conversation:c1';
const place = { messageId: 'm5', seq: 5, offset: -12 };

/** Механика окна ленты для тестов якоря места: восстановление — вручную.
 *  Якорь места зовет `restore` (исполнение — проходом геометрии хозяина). */
const stubWindow = (restore: FeedWindowApi['restore']): FeedWindowApi => ({
  restore,
  mountAround: () => false,
  reveal: () => {
    throw new Error('якорь места зовёт restore, а не reveal');
  },
  scrollTarget: () => null,
  afterScroll: () => undefined,
});

const msg = (seq: number, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id: `m${seq}`,
    conversationId: 'c1',
    seq,
    clientMessageId: `client-m${seq}`,
    author: { id: 'a1', displayName: 'Автор', avatarUrl: null },
    text: `текст ${seq}`,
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
    createdAt: '2026-12-01T09:00:00Z',
    ...extra,
  }) as ChatMessage;

const screen = (top: number, height = 40): DOMRect =>
  ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

/** Строка ленты на экране (верх и высота — экранные). */
function row(id: string, top: number, height = 40): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('data-message-id', id);
  el.getBoundingClientRect = () => screen(top, height);
  return el;
}

/** Вьюпорт ленты (верх на экране — 100) с живой геометрией прокрутки. */
function viewportWith(
  rows: HTMLElement[],
  state: { scrollTop: number; scrollHeight: number; clientHeight?: number },
): HTMLElement {
  const el = document.createElement('div');
  for (const child of rows) el.append(child);
  el.getBoundingClientRect = () => screen(100, state.clientHeight ?? 600);
  Object.defineProperty(el, 'clientHeight', { get: () => state.clientHeight ?? 600 });
  Object.defineProperty(el, 'scrollHeight', { get: () => state.scrollHeight });
  Object.defineProperty(el, 'scrollTop', {
    get: () => state.scrollTop,
    set: (value: number) => {
      state.scrollTop = value;
    },
    configurable: true,
  });
  document.body.append(el);
  return el;
}

/** Читатель в середине длинной беседы: ряд m5 наполовину над краем экрана. */
function readingViewport() {
  const state = { scrollTop: 1000, scrollHeight: 5000 };
  return { state, viewport: viewportWith([row('m5', 88)], state) };
}

beforeEach(() => {
  useFeedPositionStore.setState({ byUser: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('resolveFeedPosition — цель восстановления в загруженных сообщениях', () => {
  it('само сообщение на месте', () => {
    expect(resolveFeedPosition({ messageId: 'm3', seq: 3 }, [msg(1), msg(3)])).toEqual({
      messageId: 'm3',
      seq: 3,
    });
  });

  it('сообщение удалено — ближайший ряд не старше места', () => {
    // m3 (seq 3) удалён: читателя возвращает на m2 — то, что было над местом.
    expect(resolveFeedPosition({ messageId: 'm3', seq: 3 }, [msg(1), msg(2), msg(4)])).toEqual({
      messageId: 'm2',
      seq: 2,
    });
    expect(resolveFeedPosition({ messageId: 'gone', seq: 99 }, [msg(1), msg(4)])).toEqual({
      messageId: 'm4',
      seq: 4,
    });
  });

  it('место старше всех загруженных — null (нужен бэкфилл)', () => {
    expect(resolveFeedPosition({ messageId: 'm0', seq: 0 }, [msg(1), msg(2)])).toBeNull();
    // Строка без seq (кэш ещё не готов) рядом не считается.
    expect(resolveFeedPosition({ messageId: 'm0', seq: 1 }, [msg(0)])).toBeNull();
  });

  it('записи без строки ленты пропускаются (канал: ответы треда)', () => {
    const channel = [msg(1), msg(2, { threadRootId: 'm1' }), msg(3)];
    const isRow = (message: ChatMessage): boolean => message.threadRootId === null;
    expect(resolveFeedPosition({ messageId: 'm2', seq: 2 }, channel, isRow)).toEqual({
      messageId: 'm1',
      seq: 1,
    });
  });
});

describe('feedPositionOf — место чтения по живой геометрии', () => {
  it('первый ряд, чей низ ниже верхнего края экрана; место — его верх от края', () => {
    const state = { scrollTop: 1000, scrollHeight: 5000 };
    const viewport = viewportWith([row('m4', 30), row('m5', 88), row('m6', 140)], state);
    expect(feedPositionOf(viewport, (id) => Number(id.slice(1)))).toEqual(place);
  });

  it('строк на экране нет — null', () => {
    const state = { scrollTop: 1000, scrollHeight: 5000 };
    const viewport = viewportWith([row('m4', -200)], state);
    expect(feedPositionOf(viewport, () => 4)).toBeNull();
  });
});

describe('useFeedPositionMemory — запись места чтения', () => {
  const memory = (viewport: HTMLElement, enabled?: boolean) =>
    renderHook(() =>
      useFeedPositionMemory({
        userId: USER,
        scope: SCOPE,
        viewportRef: { current: viewport },
        items: [msg(5)],
        enabled,
      }),
    );
  const pause = (ms: number) => async (): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it('прокрутка с паузой 200 мс — место записано', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { viewport } = readingViewport();
    memory(viewport);
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    await pause(199)();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
    await pause(1)();
    expect(feedPositionFor(USER, SCOPE)).toMatchObject(place);
  });

  it('у самого низа места нет — запись снимается', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    useFeedPositionStore.getState().save(USER, SCOPE, place);
    const state = { scrollTop: 1200, scrollHeight: 1800 };
    const viewport = viewportWith([row('m5', 88)], state);
    memory(viewport);
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    await pause(200)();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('уход с ленты (переключение беседы, ссылка из сообщения) — место записано', () => {
    const { viewport } = readingViewport();
    memory(viewport).unmount();
    expect(feedPositionFor(USER, SCOPE)).toMatchObject(place);
  });

  it('закрытие страницы (pagehide) — место записано', () => {
    const { viewport } = readingViewport();
    memory(viewport);
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(feedPositionFor(USER, SCOPE)).toMatchObject(place);
  });

  it('пока ленту ведёт якорь открытия (enabled=false) — ничего не записывается', () => {
    const { viewport } = readingViewport();
    const hook = memory(viewport, false);
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    hook.unmount();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });
});

describe('FeedPositionAnchor — открыть ленту на запомненном месте', () => {
  const position = { messageId: 'm5', seq: 5, offset: -12 };

  it('окно даёт смонтированную строку, прокрутка — по её живой геометрии; один раз', () => {
    const state = { scrollTop: 3000, scrollHeight: 5000 };
    const rowEl = row('m5', 40);
    const viewport = viewportWith([rowEl], state);
    const restore = vi.fn((_id: string, onReady: (el: HTMLElement) => void) => {
      onReady(rowEl);
      return true;
    });
    const onRestored = vi.fn();
    const props = {
      position,
      isLoading: false,
      viewportRef: { current: viewport },
      feedWindow: stubWindow(restore),
      onRestored,
    };
    const { rerender } = render(<FeedPositionAnchor {...props} items={[msg(5)]} />);
    rerender(<FeedPositionAnchor {...props} items={[msg(5), msg(6)]} />);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore.mock.calls[0]![0]).toBe('m5');
    // Строка на экране в 40, край вьюпорта в 100, место −12: строка встаёт
    // на 12 px выше края.
    expect(state.scrollTop).toBe(3000 + 40 - 100 + 12);
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledWith(true);
  });

  it('цели в ленте нет — прокрутку якорь не трогает: вниз ленту ставит прыжок примитива', () => {
    const state = { scrollTop: 3000, scrollHeight: 5000 };
    const viewport = viewportWith([], state);
    const onRestored = vi.fn();
    render(
      <FeedPositionAnchor
        position={position}
        items={[msg(6)]}
        isLoading={false}
        viewportRef={{ current: viewport }}
        feedWindow={stubWindow(() => false)}
        onRestored={onRestored}
      />,
    );
    expect(onRestored).toHaveBeenCalledWith(false);
    expect(state.scrollTop).toBe(3000);
  });

  it('лента грузится — якорь ждёт готовых данных', () => {
    const state = { scrollTop: 3000, scrollHeight: 5000 };
    const viewport = viewportWith([], state);
    const onRestored = vi.fn();
    render(
      <FeedPositionAnchor
        position={position}
        items={[]}
        isLoading
        viewportRef={{ current: viewport }}
        feedWindow={stubWindow(() => false)}
        onRestored={onRestored}
      />,
    );
    expect(onRestored).not.toHaveBeenCalled();
  });
});

describe('useFeedPositionGate — место после перезапуска (кэш пуст)', () => {
  const position = { messageId: 'm50', seq: 50, offset: -12, at: Date.now() };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
      children,
    );
  const gate = (saved: typeof position | null) =>
    renderHook(
      () =>
        useFeedPositionGate({
          conversationId: 'c1',
          scope: SCOPE,
          userId: USER,
          position: saved,
          isRow: () => true,
        }),
      { wrapper },
    );
  const cache = (items: ChatMessage[], nextCursor: string | null): void => {
    vi.mocked(useConversationMessages).mockReturnValue({ data: { items, nextCursor } } as never);
  };

  it('место в загруженных — цель готова сразу, без догрузки', () => {
    cache([msg(49), msg(50), msg(51)], 'cursor-49');
    const { result } = gate(position);
    expect(result.current).toMatchObject({ messageId: 'm50', seq: 50, offset: -12 });
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('место старше кэша — историю дотягивает страницами, лента ждёт (скелет)', async () => {
    cache([msg(101), msg(102)], 'cursor-100');
    vi.mocked(ensureOlderPage).mockResolvedValue(true);
    const { result, rerender } = gate(position);
    await act(async () => {});
    expect(result.current).toBeUndefined();
    expect(ensureOlderPage).toHaveBeenCalledTimes(1);

    cache([msg(60), msg(101)], 'cursor-59'); // страница новее места
    rerender();
    await act(async () => {});
    expect(result.current).toBeUndefined();
    expect(ensureOlderPage).toHaveBeenCalledTimes(2);

    cache([msg(50), msg(60), msg(101)], null); // дотянули
    rerender();
    expect(result.current).toMatchObject({ messageId: 'm50', seq: 50 });
    expect(ensureOlderPage).toHaveBeenCalledTimes(2);
  });

  it('дотянули, а сообщение удалено — целью стал ближайший ряд не старше места', () => {
    cache([msg(40), msg(52)], null);
    const { result } = gate(position);
    expect(result.current).toMatchObject({ messageId: 'm40', seq: 40, offset: -12 });
  });

  it('история кончилась, места нет — null: беседа открывается как обычно', () => {
    cache([msg(101)], null);
    const { result } = gate(position);
    expect(result.current).toBeNull();
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('потолок бэкфилла — место снимается, лента открывается как обычно', async () => {
    useFeedPositionStore.getState().save(USER, SCOPE, { messageId: 'm50', seq: 50, offset: -12 });
    cache([msg(101)], 'cursor-100');
    vi.mocked(ensureOlderPage).mockResolvedValue(false);
    const { result } = gate(position);
    for (let attempt = 0; attempt < 61; attempt += 1) await act(async () => {});
    expect(ensureOlderPage).toHaveBeenCalledTimes(60);
    expect(result.current).toBeNull();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('места нет — null сразу, кэш сообщений не читается', () => {
    cache([msg(1)], null);
    const { result } = gate(null);
    expect(result.current).toBeNull();
    expect(useConversationMessages).toHaveBeenLastCalledWith('');
  });
});
