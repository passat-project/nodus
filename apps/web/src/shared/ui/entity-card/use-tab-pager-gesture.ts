import { useCallback, useEffect, useRef } from 'react';

import {
  AXIS_LOCK_PX,
  computeSettleDuration,
  EDGE_GUARD_PX,
  insideHorizontalScroller,
  PAGER_BLOCKED_SELECTOR,
  PAGER_EASE,
  PAGER_OVERLAY_SELECTOR,
  rubberBand,
  setIndicatorGeometry,
  shouldCommitSwipe,
  tabButtonRect,
  VELOCITY_WINDOW_MS,
  type PagerDragFrame,
  type TabPagerGestureOptions,
} from './tab-pager-math.js';

export { PAGER_EASE, setIndicatorGeometry, tabButtonRect };
export type { PagerDragFrame, TabPagerGestureOptions };

interface DragSession {
  startX: number;
  startY: number;
  originX: number;
  width: number;
  axis: 'x' | 'y' | null;
  dir: 1 | -1;
  neighborIdx: number | null;
  edge: boolean;
  samples: { x: number; t: number }[];
}

/**
 * Управляет 60fps интерактивным горизонтальным свайпом вкладок карточки (#1283):
 * - прямой апдейт GPU-свойств (`translate3d`, `scale`, `opacity`) через refs без `setState` на `touchmove`;
 * - уходящая страница едет за пальцем и плавно затемняется (`--swipe-scrim`), входящая соседняя
 *   выезжает вплотную и плавно высветляется от затемнённой до 100%;
 * - индикатор активной вкладки интерполируется синхронно с пальцем;
 * - осевая блокировка (`8px`), защита от системного Back-жеста у краёв и 100% сброс на `touchcancel`/`blur`.
 */
export function useTabPagerGesture({
  viewportRef,
  stripRef,
  indicatorRef,
  curPaneRef,
  curScrimRef,
  nextPaneRef,
  nextScrimRef,
  tabCount,
  activeIndex,
  onNeighborChange,
  onCommitIndex,
}: TabPagerGestureOptions) {
  const frameRef = useRef<PagerDragFrame | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const callbacksRef = useRef({ onNeighborChange, onCommitIndex, activeIndex, tabCount });
  callbacksRef.current = { onNeighborChange, onCommitIndex, activeIndex, tabCount };

  /** Снимает все временные стили с обеих панелей и их слоёв затемнения. */
  const clearPaneStyles = useCallback(() => {
    for (const el of [curPaneRef.current, nextPaneRef.current]) {
      if (!el) continue;
      el.style.transition = '';
      el.style.transform = '';
      el.style.opacity = '';
      el.style.willChange = '';
    }
    for (const scrim of [curScrimRef.current, nextScrimRef.current]) {
      if (!scrim) continue;
      scrim.style.transition = '';
      scrim.style.opacity = '';
    }
  }, [curPaneRef, curScrimRef, nextPaneRef, nextScrimRef]);

  /** Применяет текущий кадр драга прямо к DOM (вызывается и из `touchmove`, и при маунте соседа). */
  const applyFrame = useCallback(
    (frame: PagerDragFrame, neighborIdx: number | null) => {
      const cur = curPaneRef.current;
      const curScrim = curScrimRef.current;
      const next = nextPaneRef.current;
      const nextScrim = nextScrimRef.current;

      if (cur) {
        cur.style.transition = 'none';
        cur.style.willChange = 'transform';
        const scale = frame.edge ? 1 : 1 - frame.progress * 0.024;
        cur.style.transform = `translate3d(${frame.dx}px, 0, 0) scale(${scale})`;
      }
      if (curScrim) {
        curScrim.style.transition = 'none';
        curScrim.style.opacity = frame.edge ? '0' : String(frame.progress);
      }
      if (next && !frame.edge) {
        next.style.transition = 'none';
        next.style.willChange = 'transform';
        const scale = 0.976 + frame.progress * 0.024;
        next.style.transform = `translate3d(${frame.dx + frame.dir * frame.width}px, 0, 0) scale(${scale})`;
      }
      if (nextScrim && !frame.edge) {
        nextScrim.style.transition = 'none';
        nextScrim.style.opacity = String(1 - frame.progress);
      }
      if (!frame.edge && neighborIdx !== null) {
        const fromRect = tabButtonRect(stripRef.current, callbacksRef.current.activeIndex);
        const toRect = tabButtonRect(stripRef.current, neighborIdx);
        if (fromRect && toRect) {
          const left = fromRect.left + (toRect.left - fromRect.left) * frame.progress;
          const width = fromRect.width + (toRect.width - fromRect.width) * frame.progress;
          setIndicatorGeometry(indicatorRef.current, left, width, 'none');
        }
      }
    },
    [curPaneRef, curScrimRef, indicatorRef, nextPaneRef, nextScrimRef, stripRef],
  );

  /** Отменяет активный таймер доводки и возвращает панели в чистое состояние. */
  const cancelSettle = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    frameRef.current = null;
    clearPaneStyles();
  }, [clearPaneStyles]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    let session: DragSession | null = null;

    const releaseWindow = () => {
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onCancel);
      window.removeEventListener('blur', onCancel);
    };

    const settleTo = (commit: boolean, s: DragSession, vx: number) => {
      const w = s.width || 390;
      const progress = frameRef.current?.progress ?? 0;
      const duration = computeSettleDuration(w, progress, commit, vx, s.edge);
      const tTransform = `transform ${duration}ms ${PAGER_EASE}`;
      const tOpacity = `opacity ${duration}ms ${PAGER_EASE}`;

      const cur = curPaneRef.current;
      const curScrim = curScrimRef.current;
      const next = nextPaneRef.current;
      const nextScrim = nextScrimRef.current;

      if (cur) {
        cur.style.transition = tTransform;
        cur.style.transform = commit
          ? `translate3d(${-s.dir * w}px, 0, 0) scale(0.976)`
          : 'translate3d(0, 0, 0) scale(1)';
      }
      if (curScrim) {
        curScrim.style.transition = tOpacity;
        curScrim.style.opacity = commit ? '1' : '0';
      }
      if (next && !s.edge) {
        next.style.transition = tTransform;
        next.style.transform = commit
          ? 'translate3d(0, 0, 0) scale(1)'
          : `translate3d(${s.dir * w}px, 0, 0) scale(0.976)`;
      }
      if (nextScrim && !s.edge) {
        nextScrim.style.transition = tOpacity;
        nextScrim.style.opacity = commit ? '0' : '1';
      }

      const targetIdx =
        commit && s.neighborIdx !== null ? s.neighborIdx : callbacksRef.current.activeIndex;
      const targetRect = tabButtonRect(stripRef.current, targetIdx);
      if (targetRect) {
        setIndicatorGeometry(
          indicatorRef.current,
          targetRect.left,
          targetRect.width,
          `transform ${duration}ms ${PAGER_EASE}, width ${duration}ms ${PAGER_EASE}`,
        );
      }

      frameRef.current = null;
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (commit && s.neighborIdx !== null) {
          callbacksRef.current.onCommitIndex(s.neighborIdx);
        } else {
          clearPaneStyles();
          callbacksRef.current.onNeighborChange(null);
        }
      }, duration + 16);
    };

    const setDirection = (s: DragSession, dir: 1 | -1) => {
      const { activeIndex: idx, tabCount: count } = callbacksRef.current;
      const target = idx + dir;
      s.dir = dir;
      if (target >= 0 && target < count) {
        s.edge = false;
        s.neighborIdx = target;
        callbacksRef.current.onNeighborChange({ index: target, dir });
      } else {
        s.edge = true;
        s.neighborIdx = null;
        callbacksRef.current.onNeighborChange(null);
      }
    };

    const onMove = (e: TouchEvent) => {
      const s = session;
      if (!s) return;
      if (e.touches.length !== 1) {
        onCancel();
        return;
      }
      const touch = e.touches[0]!;
      const rawDx = touch.clientX - s.startX;
      const rawDy = touch.clientY - s.startY;

      if (s.axis === null) {
        if (Math.abs(rawDy) > AXIS_LOCK_PX && Math.abs(rawDy) >= Math.abs(rawDx)) {
          s.axis = 'y';
          releaseWindow();
          session = null;
          return;
        }
        if (Math.abs(rawDx) < AXIS_LOCK_PX || Math.abs(rawDx) <= Math.abs(rawDy) * 1.25) return;
        s.axis = 'x';
        s.originX = touch.clientX;
        s.samples = [{ x: touch.clientX, t: e.timeStamp }];
        setDirection(s, rawDx < 0 ? 1 : -1);
      }

      if (s.axis !== 'x') return;
      if (e.cancelable) e.preventDefault();

      const delta = touch.clientX - s.originX;
      if (delta !== 0) {
        const nextDir: 1 | -1 = delta < 0 ? 1 : -1;
        if (nextDir !== s.dir) setDirection(s, nextDir);
      }

      s.samples.push({ x: touch.clientX, t: e.timeStamp });
      while (s.samples.length > 2 && e.timeStamp - s.samples[0]!.t > VELOCITY_WINDOW_MS) {
        s.samples.shift();
      }

      const dx = s.edge ? rubberBand(delta) : Math.max(-s.width, Math.min(s.width, delta));
      const progress = s.edge ? 0 : Math.min(1, Math.abs(dx) / Math.max(1, s.width));
      const frame: PagerDragFrame = { dx, dir: s.dir, progress, width: s.width, edge: s.edge };
      frameRef.current = frame;
      applyFrame(frame, s.neighborIdx);
    };

    const onEnd = (e: TouchEvent) => {
      const s = session;
      session = null;
      releaseWindow();
      if (!s || s.axis !== 'x') return;
      const lastX = e.changedTouches[0]?.clientX ?? s.originX;
      const first = s.samples[0] ?? { x: s.originX, t: e.timeStamp };
      const vx = (lastX - first.x) / Math.max(1, e.timeStamp - first.t);
      const commit = shouldCommitSwipe({
        edge: s.edge,
        hasNeighbor: s.neighborIdx !== null,
        dir: s.dir,
        vx,
        moved: Math.abs(lastX - s.originX),
        progress: frameRef.current?.progress ?? 0,
      });
      settleTo(commit, s, vx);
    };

    const onCancel = () => {
      const s = session;
      session = null;
      releaseWindow();
      if (!s || s.axis !== 'x') return;
      settleTo(false, s, 0);
    };

    const onStart = (e: TouchEvent) => {
      if (callbacksRef.current.tabCount < 2 || e.touches.length !== 1) return;
      const touch = e.touches[0]!;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (touch.clientX < EDGE_GUARD_PX || touch.clientX > window.innerWidth - EDGE_GUARD_PX) {
        return;
      }
      if (document.querySelector(PAGER_OVERLAY_SELECTOR)) return;
      if (target.closest(PAGER_BLOCKED_SELECTOR)) return;
      if (insideHorizontalScroller(target, viewport)) return;

      if (settleTimerRef.current !== null) {
        cancelSettle();
        callbacksRef.current.onNeighborChange(null);
      }

      session = {
        startX: touch.clientX,
        startY: touch.clientY,
        originX: touch.clientX,
        width: viewport.clientWidth || window.innerWidth,
        axis: null,
        dir: 1,
        neighborIdx: null,
        edge: false,
        samples: [{ x: touch.clientX, t: e.timeStamp }],
      };
      window.addEventListener('touchmove', onMove, { passive: false });
      window.addEventListener('touchend', onEnd, { passive: true });
      window.addEventListener('touchcancel', onCancel, { passive: true });
      window.addEventListener('blur', onCancel);
    };

    viewport.addEventListener('touchstart', onStart, { passive: true });
    return () => {
      viewport.removeEventListener('touchstart', onStart);
      releaseWindow();
      cancelSettle();
    };
  }, [
    applyFrame,
    cancelSettle,
    clearPaneStyles,
    curPaneRef,
    curScrimRef,
    indicatorRef,
    nextPaneRef,
    nextScrimRef,
    stripRef,
    viewportRef,
  ]);

  return { frameRef, applyFrame, clearPaneStyles, cancelSettle };
}
