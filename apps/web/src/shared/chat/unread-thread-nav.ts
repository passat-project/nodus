import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChatMessage, ThreadState } from '@nodus/contracts';

import { useJumpStore } from './jump-store.js';
import type { FeedWindowApi } from './use-feed-window.js';

/** Направление прокрутки к ближайшему непрочитанному обсуждению канала (#1297). */
export type UnreadThreadDirection = 'up' | 'down';

/** Цель навигации к ближайшему непрочитанному обсуждению. */
export interface UnreadThreadTarget {
  rootId: string;
  direction: UnreadThreadDirection;
}

/** Состояние режима навигации к непрочитанным тредам для кнопки `FeedScrollerButton`. */
export interface UnreadThreadNavState {
  /** Число обсуждений канала с непрочитанными ответами. */
  count: number;
  /** Направление стрелки к ближайшему непрочитанному обсуждению. */
  direction: UnreadThreadDirection;
  /** Прокручивает ленту к ближайшему непрочитанному обсуждению и открывает его панель. */
  onNavigate: () => void;
}

/**
 * Собирает список id постов-корней с непрочитанными ответами (#1297).
 * Порядок детерминирован: посты из загруженной ленты идут от свежих к старым
 * (чтобы при равной дистанции внизу ленты выбирался ближайший к текущему краю),
 * а посты старее кэша — в конце списка.
 */
export function collectUnreadThreadIds(
  threadStates: ReadonlyMap<string, ThreadState> | undefined,
  roots: readonly ChatMessage[],
): string[] {
  if (!threadStates || threadStates.size === 0) return [];
  const rootIndex = new Map<string, number>();
  for (let i = 0; i < roots.length; i += 1) {
    rootIndex.set(roots[i]!.id, i);
  }
  const unread: string[] = [];
  for (const [rootId, state] of threadStates) {
    if (state.unreadCount > 0) unread.push(rootId);
  }
  unread.sort((a, b) => (rootIndex.get(b) ?? -1) - (rootIndex.get(a) ?? -1));
  return unread;
}

/**
 * Выбирает ближайшее к текущей области просмотра непрочитанное обсуждение
 * и направление прокрутки к нему (`up` или `down`, #1297).
 * Если открыт один из непрочитанных тредов и есть другие — предпочитает следующий.
 */
export function pickNearestUnreadThread({
  unreadThreadIds,
  openThreadId,
  viewport,
  feedWindow,
}: {
  unreadThreadIds: readonly string[];
  openThreadId: string | null;
  viewport: HTMLElement | null;
  feedWindow?: FeedWindowApi | null;
}): UnreadThreadTarget | null {
  if (unreadThreadIds.length === 0) return null;
  const others = openThreadId
    ? unreadThreadIds.filter((id) => id !== openThreadId)
    : unreadThreadIds;
  const pool = others.length > 0 ? others : unreadThreadIds;

  const vpRect = viewport ? viewport.getBoundingClientRect() : null;
  const currentScrollTop = viewport?.scrollTop ?? 0;

  let best: { rootId: string; direction: UnreadThreadDirection; distance: number } | null = null;

  for (const rootId of pool) {
    let direction: UnreadThreadDirection = 'up';
    let distance = Number.POSITIVE_INFINITY;

    const el = viewport?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(rootId)}"]`);
    if (el && vpRect) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= vpRect.top + 8) {
        direction = 'up';
        distance = vpRect.top - rect.bottom;
      } else if (rect.top >= vpRect.bottom - 8) {
        direction = 'down';
        distance = rect.top - vpRect.bottom;
      } else {
        // Пост уже виден в окне: стрелка вверх («к обсуждению»), дистанция 0.
        direction = 'up';
        distance = 0;
      }
    } else if (feedWindow) {
      const approxTop = feedWindow.scrollTarget(rootId, { align: 'center' });
      if (approxTop !== null) {
        direction = approxTop <= currentScrollTop ? 'up' : 'down';
        distance = Math.abs(currentScrollTop - approxTop);
      }
    }

    if (!best || distance < best.distance) {
      best = { rootId, direction, distance };
    }
  }

  return best ? { rootId: best.rootId, direction: best.direction } : null;
}

/**
 * Хук навигации по непрочитанным обсуждениям канала (`ChannelFeed`, #1297):
 * отслеживает ближайший непрочитанный тред при скролле ленты и по клику
 * перелетает к его посту-корню (с бэкфиллом при необходимости) и открывает панель треда.
 */
export function useChannelUnreadThreadNav({
  conversationId,
  roots,
  threadStates,
  openThreadId,
  viewportRef,
  feedWindow,
  onOpenThread,
}: {
  conversationId: string;
  roots: readonly ChatMessage[];
  threadStates: ReadonlyMap<string, ThreadState> | undefined;
  openThreadId: string | null;
  viewportRef: RefObject<HTMLElement | null>;
  feedWindow?: FeedWindowApi | null;
  onOpenThread: (rootId: string) => void;
}): UnreadThreadNavState | null {
  const unreadThreadIds = useMemo(
    () => collectUnreadThreadIds(threadStates, roots),
    [threadStates, roots],
  );
  const count = unreadThreadIds.length;
  const [direction, setDirection] = useState<UnreadThreadDirection>('up');

  const live = useRef({ unreadThreadIds, openThreadId, feedWindow, onOpenThread, conversationId });
  live.current = { unreadThreadIds, openThreadId, feedWindow, onOpenThread, conversationId };

  const syncDirection = useCallback(() => {
    const next = pickNearestUnreadThread({
      unreadThreadIds: live.current.unreadThreadIds,
      openThreadId: live.current.openThreadId,
      viewport: viewportRef.current,
      feedWindow: live.current.feedWindow,
    });
    if (next) setDirection(next.direction);
  }, [viewportRef]);

  useEffect(() => {
    if (count === 0) return;
    syncDirection();
    const viewport = viewportRef.current;
    if (!viewport) return;
    let raf = 0;
    const onScroll = () => {
      if (raf !== 0) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        syncDirection();
      });
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (raf !== 0) window.cancelAnimationFrame(raf);
    };
  }, [count, openThreadId, roots.length, syncDirection, unreadThreadIds, viewportRef]);

  const onNavigate = useCallback(() => {
    const target = pickNearestUnreadThread({
      unreadThreadIds: live.current.unreadThreadIds,
      openThreadId: live.current.openThreadId,
      viewport: viewportRef.current,
      feedWindow: live.current.feedWindow,
    });
    const rootId = target?.rootId ?? live.current.unreadThreadIds[0];
    if (!rootId) return;
    useJumpStore.getState().request(live.current.conversationId, rootId);
    live.current.onOpenThread(rootId);
  }, [viewportRef]);

  return useMemo(
    () => (count > 0 ? { count, direction, onNavigate } : null),
    [count, direction, onNavigate],
  );
}
