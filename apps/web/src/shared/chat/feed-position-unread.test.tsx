// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { resetAttentionForTests } from '../attention/attention-store.js';
import { useFeedPositionMemory } from './feed-position.js';
import { feedPositionFor, useFeedPositionStore } from './feed-position-store.js';
import { bindScrollOwner, releaseScrollOwner } from './scroll-owner.js';

const USER = 'u1';
const SCOPE = 'conversation:c1';

const msg = (seq: number): ChatMessage =>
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
  }) as ChatMessage;

function makeViewport(scrollTop = 1000, scrollHeight = 5000, clientHeight = 600): HTMLElement {
  const el = document.createElement('div');
  const row = document.createElement('div');
  row.setAttribute('data-message-id', 'm5');
  row.getBoundingClientRect = () =>
    ({ top: 88, bottom: 128, height: 40, left: 0, right: 0, width: 0, x: 0, y: 88 }) as DOMRect;
  el.append(row);
  el.getBoundingClientRect = () =>
    ({
      top: 100,
      bottom: 100 + clientHeight,
      height: clientHeight,
      left: 0,
      right: 0,
      width: 0,
      x: 0,
      y: 100,
    }) as DOMRect;
  Object.defineProperty(el, 'clientHeight', { get: () => clientHeight });
  Object.defineProperty(el, 'scrollHeight', { get: () => scrollHeight });
  Object.defineProperty(el, 'scrollTop', { value: scrollTop, writable: true });
  document.body.append(el);
  return el;
}

beforeEach(() => {
  resetAttentionForTests();
  useFeedPositionStore.setState({ byUser: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('useFeedPositionMemory — открытие на якоре непрочитанных (#1611)', () => {
  it('вход на плашку непрочитанных без ручного скролла и выход — место не сохраняется, чтобы повторный вход сдвинул ленту к новой плашке', () => {
    const viewport = makeViewport();
    const { rerender, unmount } = renderHook(
      ({ enabled }) =>
        useFeedPositionMemory({
          userId: USER,
          scope: SCOPE,
          viewportRef: { current: viewport },
          items: [msg(5)],
          enabled,
          ignoreInitialOffset: true,
        }),
      { initialProps: { enabled: false } },
    );
    // Программный скролл якоря во время фазы anchoring не должен планировать сохранение.
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    rerender({ enabled: true });
    unmount();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('программная доводка settleByGeometry (активный scrollOwner) не сохраняет ложное место, а ручной скролл после уступки — сохраняет', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const viewport = makeViewport();
    renderHook(() =>
      useFeedPositionMemory({
        userId: USER,
        scope: SCOPE,
        viewportRef: { current: viewport },
        items: [msg(5)],
        enabled: true,
        ignoreInitialOffset: true,
      }),
    );

    let unbind = (): void => undefined;
    const stop = vi.fn(() => unbind());
    unbind = bindScrollOwner(viewport, stop, false);
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(feedPositionFor(USER, SCOPE)).toBeNull();

    // Читатель крутит колёсико — владение снимается, и теперь прокрутка сохраняет место.
    act(() => {
      viewport.dispatchEvent(new Event('wheel'));
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(feedPositionFor(USER, SCOPE)).toMatchObject({ messageId: 'm5', seq: 5, offset: -12 });
    releaseScrollOwner(viewport);
  });

  it('прокрутил колёсико вниз, читая непрочитанные (граница readSeq на экране), и вышел — место очищается для новой плашки сверху', () => {
    const viewport = makeViewport();
    const row10 = document.createElement('div');
    row10.setAttribute('data-message-id', 'm10');
    row10.getBoundingClientRect = () =>
      ({ top: 620, bottom: 660, height: 40, left: 0, right: 0, width: 0, x: 0, y: 620 }) as DOMRect;
    viewport.append(row10);

    const { unmount } = renderHook(() =>
      useFeedPositionMemory({
        userId: USER,
        scope: SCOPE,
        viewportRef: { current: viewport },
        items: [msg(5), msg(10), msg(11)],
        enabled: true,
        ignoreInitialOffset: true,
        unreadCount: 40,
        readSeq: 10,
      }),
    );

    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    unmount();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('ушёл далеко вверх в старую историю (все видимые строки старше readSeq) — место чтения сохраняется (#1135)', () => {
    const viewport = makeViewport();
    const { unmount } = renderHook(() =>
      useFeedPositionMemory({
        userId: USER,
        scope: SCOPE,
        viewportRef: { current: viewport },
        items: [msg(5), msg(50), msg(51)],
        enabled: true,
        ignoreInitialOffset: true,
        unreadCount: 40,
        readSeq: 50,
      }),
    );

    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    unmount();
    expect(feedPositionFor(USER, SCOPE)).toMatchObject({ messageId: 'm5', seq: 5, offset: -12 });
  });
});
