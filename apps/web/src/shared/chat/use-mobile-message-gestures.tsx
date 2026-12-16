import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import type { LongPressHandlers } from '../lib/use-long-press.js';
import {
  applySwipeDomFrame,
  clearSwipeDomFrame,
  computeSwipeReplyOffset,
  isDoubleTapSurface,
  MobileMessageGestureOverlay,
  SWIPE_TRIGGER_PX,
  triggerHaptic,
} from './mobile-message-gesture-overlay.js';
import { useReactionToggle } from './reaction-mutations.js';
import { REACTION_BASE } from './reaction-presets.js';
import { recordReactionUse } from './reaction-usage.js';

export { computeSwipeReplyOffset, MobileMessageGestureOverlay };

const DOUBLE_TAP_WINDOW_MS = 320;
const SINGLE_TAP_MAX_MS = 280;
const TAP_SLOP_PX = 12;
const DOUBLE_TAP_DISTANCE_PX = 40;
const DOUBLE_TAP_DEDUP_MS = 450;
/** Окно подавления синтетического `click` после свайпа/двойного тапа (мс), чтобы не глотать следующий реальный тап. */
const CLICK_SUPPRESS_WINDOW_MS = 400;
const SWIPE_EDGE_GUARD_PX = 20;
const SWIPE_AXIS_LOCK_PX = 10;
const REACTION_BURST_MS = 460;

/** Элементы, внутри которых свайп-ответ не должен перехватывать жест. */
const SWIPE_BLOCKED_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-no-swipe]';

interface TouchSession {
  startX: number;
  startY: number;
  startTime: number;
  target: EventTarget | null;
  canSwipe: boolean;
  axis: 'x' | 'y' | null;
  swiping: boolean;
  armed: boolean;
  moved: boolean;
}

/**
 * Единый контроллер мобильных жестов сообщения (#1619):
 * - двойной тап (и `dblclick` на мобильном вьюпорте) по пузырю оптимистично ставит/снимает `👍`;
 * - 60fps свайп влево по строке плавно сдвигает пузырь через DOM ref и запускает быстрый ответ;
 * - композируется с `useLongPress` мобильной шторки действий без конфликтов.
 */
export function useMobileMessageGestures({
  enabled,
  message,
  canReact,
  canSwipeReply,
  onSwipeReply,
  longPress,
}: {
  enabled: boolean;
  message: ChatMessage;
  canReact: boolean;
  canSwipeReply: boolean;
  onSwipeReply?: () => void;
  longPress?: LongPressHandlers;
}) {
  const toggleReaction = useReactionToggle(message.conversationId);
  const contentRef = useRef<HTMLSpanElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const lastDoubleTapAtRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const sessionRef = useRef<TouchSession | null>(null);
  const cleanupTimerRef = useRef<number | null>(null);
  const burstTimerRef = useRef<number | null>(null);
  const [burstKey, setBurstKey] = useState(0);

  const stateRef = useRef({
    enabled,
    message,
    canReact,
    canSwipeReply,
    onSwipeReply,
    longPress,
    toggleReaction,
  });
  stateRef.current = {
    enabled,
    message,
    canReact,
    canSwipeReply,
    onSwipeReply,
    longPress,
    toggleReaction,
  };

  const resetSwipeDom = useCallback((animate: boolean) => {
    if (cleanupTimerRef.current !== null) {
      window.clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
    clearSwipeDomFrame(contentRef.current, indicatorRef.current, animate);
    if (animate) {
      cleanupTimerRef.current = window.setTimeout(() => {
        cleanupTimerRef.current = null;
        clearSwipeDomFrame(contentRef.current, indicatorRef.current, false);
      }, 240);
    }
  }, []);

  /** Ставит или снимает базовую реакцию `👍` с визуальной вспышкой и хаптиком. */
  const toggleBaseReaction = useCallback(() => {
    const { message: msg, canReact: allowed, toggleReaction: mutateHook } = stateRef.current;
    if (!allowed) return;
    const active = (msg.reactions ?? []).some((r) => r.emoji === REACTION_BASE && r.mine);
    if (!active) recordReactionUse(REACTION_BASE);
    mutateHook.mutate({ messageId: msg.id, emoji: REACTION_BASE, remove: active });
    triggerHaptic(10);
    window.getSelection()?.removeAllRanges();
    if (!active) {
      setBurstKey((n) => n + 1);
      if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
      burstTimerRef.current = window.setTimeout(() => {
        burstTimerRef.current = null;
        setBurstKey(0);
      }, REACTION_BURST_MS);
    }
  }, []);

  const windowListenersRef = useRef<{
    move: (e: TouchEvent) => void;
    end: (e: TouchEvent) => void;
    cancel: () => void;
  } | null>(null);

  const releaseWindow = useCallback(() => {
    const listeners = windowListenersRef.current;
    if (!listeners) return;
    window.removeEventListener('touchmove', listeners.move);
    window.removeEventListener('touchend', listeners.end);
    window.removeEventListener('touchcancel', listeners.cancel);
    window.removeEventListener('blur', listeners.cancel);
    windowListenersRef.current = null;
  }, []);

  useEffect(
    () => () => {
      releaseWindow();
      resetSwipeDom(false);
      if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
    },
    [releaseWindow, resetSwipeDom],
  );

  const onTouchStart = useCallback(
    (event: React.TouchEvent) => {
      const { enabled: isOn, canSwipeReply: swipeOn, longPress: lp } = stateRef.current;
      lp?.onTouchStart(event);
      if (!isOn || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!touch) return;

      // Новый реальный тап сбрасывает окно подавления от предыдущего жеста.
      suppressClickUntilRef.current = 0;
      releaseWindow();
      const target = event.target;
      const insideEdge =
        touch.clientX < SWIPE_EDGE_GUARD_PX ||
        touch.clientX > window.innerWidth - SWIPE_EDGE_GUARD_PX;
      const blocked = target instanceof Element && Boolean(target.closest(SWIPE_BLOCKED_SELECTOR));
      const canSwipe = swipeOn && !insideEdge && !blocked;

      sessionRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        target,
        canSwipe,
        axis: null,
        swiping: false,
        armed: false,
        moved: false,
      };

      const onWindowCancel = () => {
        const s = sessionRef.current;
        sessionRef.current = null;
        releaseWindow();
        if (s?.swiping) resetSwipeDom(true);
      };

      const onWindowMove = (nativeEvent: TouchEvent) => {
        const s = sessionRef.current;
        if (!s || nativeEvent.touches.length !== 1) return onWindowCancel();
        const t = nativeEvent.touches[0];
        if (!t) return;
        const rawDx = t.clientX - s.startX;
        const rawDy = t.clientY - s.startY;
        if (Math.abs(rawDx) > TAP_SLOP_PX || Math.abs(rawDy) > TAP_SLOP_PX) s.moved = true;
        if (!s.canSwipe) return;

        if (s.axis === null) {
          if (Math.abs(rawDy) >= SWIPE_AXIS_LOCK_PX && Math.abs(rawDy) >= Math.abs(rawDx)) {
            // Отдаём вертикальную прокрутку композитору браузера немедленно, снимая non-passive слушатели.
            sessionRef.current = null;
            releaseWindow();
            return;
          }
          if (rawDx < -SWIPE_AXIS_LOCK_PX && Math.abs(rawDx) > Math.abs(rawDy) * 1.35) {
            s.axis = 'x';
            s.swiping = true;
            lastTapRef.current = null;
            stateRef.current.longPress?.onTouchCancel();
            if (cleanupTimerRef.current !== null) {
              window.clearTimeout(cleanupTimerRef.current);
              cleanupTimerRef.current = null;
            }
          } else {
            return;
          }
        }
        if (s.axis !== 'x') return;
        if (nativeEvent.cancelable) nativeEvent.preventDefault();

        const offset = computeSwipeReplyOffset(rawDx);
        // Проверяем строго сдвиг ВЛЕВО (`rawDx <= -SWIPE_TRIGGER_PX`), чтобы уход пальца вправо отменял ответ.
        const nowArmed = rawDx <= -SWIPE_TRIGGER_PX;
        if (nowArmed && !s.armed) triggerHaptic(12);
        s.armed = nowArmed;
        applySwipeDomFrame(contentRef.current, indicatorRef.current, offset, nowArmed);
      };

      const onWindowEnd = (nativeEvent: TouchEvent) => {
        const s = sessionRef.current;
        sessionRef.current = null;
        releaseWindow();
        if (!s) return;

        if (s.swiping) {
          suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_WINDOW_MS;
          const shouldReply = s.armed;
          resetSwipeDom(true);
          if (shouldReply) stateRef.current.onSwipeReply?.();
          return;
        }

        const elapsed = Date.now() - s.startTime;
        if (
          !s.moved &&
          elapsed <= SINGLE_TAP_MAX_MS &&
          stateRef.current.canReact &&
          isDoubleTapSurface(s.target)
        ) {
          const endTouch = nativeEvent.changedTouches[0];
          const x = endTouch?.clientX ?? s.startX;
          const y = endTouch?.clientY ?? s.startY;
          const now = Date.now();
          const prev = lastTapRef.current;
          if (
            prev &&
            now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
            Math.hypot(x - prev.x, y - prev.y) <= DOUBLE_TAP_DISTANCE_PX
          ) {
            lastTapRef.current = null;
            lastDoubleTapAtRef.current = now;
            suppressClickUntilRef.current = now + CLICK_SUPPRESS_WINDOW_MS;
            if (nativeEvent.cancelable) nativeEvent.preventDefault();
            toggleBaseReaction();
          } else {
            lastTapRef.current = { time: now, x, y };
          }
        }
      };

      windowListenersRef.current = { move: onWindowMove, end: onWindowEnd, cancel: onWindowCancel };
      window.addEventListener('touchmove', onWindowMove, { passive: !canSwipe });
      window.addEventListener('touchend', onWindowEnd, { passive: false });
      window.addEventListener('touchcancel', onWindowCancel, { passive: true });
      window.addEventListener('blur', onWindowCancel);
    },
    [releaseWindow, resetSwipeDom, toggleBaseReaction],
  );

  const onTouchMove = useCallback((e: React.TouchEvent) => {
    stateRef.current.longPress?.onTouchMove(e);
  }, []);
  const onTouchEnd = useCallback(() => {
    stateRef.current.longPress?.onTouchEnd();
  }, []);
  const onTouchCancel = useCallback(() => {
    stateRef.current.longPress?.onTouchCancel();
  }, []);
  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (suppressClickUntilRef.current > 0) {
      const active = Date.now() <= suppressClickUntilRef.current;
      suppressClickUntilRef.current = 0;
      if (active) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    stateRef.current.longPress?.onClickCapture(event);
  }, []);

  /** Обработка `dblclick` на мобильном вьюпорте с защитой от дубля после touch double-tap. */
  const onMobileDoubleClick = useCallback(
    (event: React.MouseEvent) => {
      if (!stateRef.current.canReact) return;
      if (Date.now() - lastDoubleTapAtRef.current < DOUBLE_TAP_DEDUP_MS) return;
      if (!isDoubleTapSurface(event.target)) return;
      toggleBaseReaction();
    },
    [toggleBaseReaction],
  );

  return {
    contentRef,
    indicatorRef,
    burstKey,
    triggerProps: enabled
      ? { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, onClickCapture }
      : undefined,
    onMobileDoubleClick,
  };
}
