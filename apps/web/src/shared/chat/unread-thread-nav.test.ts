// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ChatMessage, ThreadState } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useJumpStore } from './jump-store.js';
import {
  collectUnreadThreadIds,
  pickNearestUnreadThread,
  useChannelUnreadThreadNav,
} from './unread-thread-nav.js';
import type { FeedWindowApi } from './use-feed-window.js';

/** Тесты навигации по непрочитанным обсуждениям канала (#1297). */

function rootMsg(id: string, seq: number): ChatMessage {
  return {
    id,
    conversationId: 'conv-1',
    seq,
    clientMessageId: `c-${id}`,
    author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
    text: `Пост ${id}`,
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 1,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-07T09:00:00Z',
  };
}

function makeStates(entries: Array<[string, number]>): Map<string, ThreadState> {
  return new Map(
    entries.map(([id, unreadCount]) => [id, { threadRootId: id, watched: true, unreadCount }]),
  );
}

function makeViewport(rect: { top: number; bottom: number }, scrollTop = 0): HTMLDivElement {
  const vp = document.createElement('div');
  vp.scrollTop = scrollTop;
  vp.getBoundingClientRect = () => new DOMRect(0, rect.top, 600, rect.bottom - rect.top);
  return vp;
}

function addRow(vp: HTMLElement, id: string, top: number, bottom: number): HTMLDivElement {
  const row = document.createElement('div');
  row.setAttribute('data-message-id', id);
  row.getBoundingClientRect = () => new DOMRect(0, top, 500, bottom - top);
  vp.appendChild(row);
  return row;
}

beforeEach(() => {
  useJumpStore.setState({ target: null });
});

afterEach(cleanup);

describe('collectUnreadThreadIds (#1297)', () => {
  it('возвращает только треды с unreadCount > 0, от свежих корней к старым и затем вне кэша', () => {
    const roots = [rootMsg('r1', 1), rootMsg('r2', 2), rootMsg('r3', 3)];
    const states = makeStates([
      ['r-old', 2],
      ['r1', 1],
      ['r2', 0],
      ['r3', 4],
    ]);
    expect(collectUnreadThreadIds(states, roots)).toEqual(['r3', 'r1', 'r-old']);
    expect(collectUnreadThreadIds(undefined, roots)).toEqual([]);
  });
});

describe('pickNearestUnreadThread (#1297)', () => {
  it('выбирает ближайший тред выше текущей области просмотра с направлением up', () => {
    const vp = makeViewport({ top: 100, bottom: 500 });
    addRow(vp, 'r1', -400, -300); // дистанция 400 вверх
    addRow(vp, 'r2', -50, 20); // дистанция 80 вверх (ближе!)
    const picked = pickNearestUnreadThread({
      unreadThreadIds: ['r2', 'r1'],
      openThreadId: null,
      viewport: vp,
    });
    expect(picked).toEqual({ rootId: 'r2', direction: 'up' });
  });

  it('выбирает направление down, если ближайший непрочитанный тред ниже сгиба', () => {
    const vp = makeViewport({ top: 100, bottom: 500 });
    addRow(vp, 'r1', -600, -500); // дистанция 600 вверх
    addRow(vp, 'r3', 560, 640); // дистанция 60 вниз (ближе!)
    const picked = pickNearestUnreadThread({
      unreadThreadIds: ['r3', 'r1'],
      openThreadId: null,
      viewport: vp,
    });
    expect(picked).toEqual({ rootId: 'r3', direction: 'down' });
  });

  it('использует feedWindow.scrollTarget для постов за пределами окна DOM и up для старее кэша', () => {
    const vp = makeViewport({ top: 0, bottom: 400 }, 2000);
    const feedWindow: FeedWindowApi = {
      reveal: () => true,
      revealTail: () => true,
      restore: () => true,
      mountAround: () => true,
      isTailMounted: () => false,
      scrollTarget: (id) => (id === 'r-win' ? 1400 : null),
      afterScroll: () => undefined,
    };
    const picked = pickNearestUnreadThread({
      unreadThreadIds: ['r-win', 'r-ancient'],
      openThreadId: null,
      viewport: vp,
      feedWindow,
    });
    expect(picked).toEqual({ rootId: 'r-win', direction: 'up' });

    // Если остались только треды старее загруженного кэша — направление вверх.
    const ancient = pickNearestUnreadThread({
      unreadThreadIds: ['r-ancient'],
      openThreadId: null,
      viewport: vp,
      feedWindow,
    });
    expect(ancient).toEqual({ rootId: 'r-ancient', direction: 'up' });
  });

  it('предпочитает другой непрочитанный тред, если один уже открыт в боковой панели', () => {
    const vp = makeViewport({ top: 100, bottom: 500 });
    addRow(vp, 'r2', 150, 250);
    addRow(vp, 'r1', -100, -20);
    const picked = pickNearestUnreadThread({
      unreadThreadIds: ['r2', 'r1'],
      openThreadId: 'r2',
      viewport: vp,
    });
    expect(picked).toEqual({ rootId: 'r1', direction: 'up' });
  });
});

describe('useChannelUnreadThreadNav (#1297)', () => {
  it('возвращает null без непрочитанных тредов и навигирует с раскрытием панели при клике', () => {
    const vp = makeViewport({ top: 100, bottom: 500 });
    addRow(vp, 'r1', -80, 0);
    const onOpenThread = vi.fn();
    const roots = [rootMsg('r1', 1), rootMsg('r2', 2)];

    const { result, rerender } = renderHook(
      ({ states }: { states: Map<string, ThreadState> }) =>
        useChannelUnreadThreadNav({
          conversationId: 'conv-1',
          roots,
          threadStates: states,
          openThreadId: null,
          viewportRef: { current: vp },
          onOpenThread,
        }),
      { initialProps: { states: makeStates([['r1', 0]]) } },
    );

    expect(result.current).toBeNull();

    rerender({
      states: makeStates([
        ['r1', 2],
        ['r-old', 1],
      ]),
    });
    expect(result.current?.count).toBe(2);
    expect(result.current?.direction).toBe('up');

    act(() => {
      result.current?.onNavigate();
    });

    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: 'r1',
      threadRootId: null,
    });
    expect(onOpenThread).toHaveBeenCalledWith('r1');
  });
});
