import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { useIsMobile } from '../../lib/use-mobile.js';
import { bindVoiceHoldWindowListeners } from './voice-hold-listeners.js';
import {
  VOICE_HOLD_CANCEL_PX,
  VOICE_HOLD_IDLE_STATE,
  VOICE_HOLD_LOCK_PX,
  VOICE_HOLD_TAP_MS,
  clamp01,
  vibrateHold,
  type VoiceHoldBinding,
  type VoiceHoldGesture,
  type VoiceHoldState,
} from './voice-hold-gesture.js';

export type {
  VoiceHoldBinding,
  VoiceHoldHandlers,
  VoiceHoldPhase,
  VoiceHoldState,
} from './voice-hold-gesture.js';

export {
  VOICE_HOLD_CANCEL_PX,
  VOICE_HOLD_LOCK_PX,
  VOICE_HOLD_TAP_MS,
} from './voice-hold-gesture.js';

/**
 * Запись голосового по удержанию микрофона на телефоне (#1301):
 * `pointerdown` запускает запись, отпускание отправляет, свайп влево отменяет,
 * свайп вверх закрепляет запись («замок») — панель записи остаётся после
 * отпускания. ПК и Tauri остаются на клике (`enabled = false`).
 */

export function useVoiceHold({
  enabled,
  onStart,
  onSend,
  onDiscard,
  onHint,
}: {
  /** Принудительный режим (тесты); без него — мобильный вьюпорт вне Tauri. */
  enabled?: boolean;
  /** Старт записи; `true` — микрофон реально пишет. */
  onStart: () => Promise<boolean>;
  /** Отправить запись сразу после отпускания. */
  onSend: () => void | Promise<void>;
  /** Сбросить запись (отмена/тап/потеря указателя). */
  onDiscard: () => void;
  /** Подсказка «удерживайте для записи» на случайный короткий тап. */
  onHint: () => void;
}): VoiceHoldBinding {
  const mobile = useIsMobile();
  const active = enabled ?? mobile;

  const callbacksRef = useRef({ onStart, onSend, onDiscard, onHint });
  const enabledRef = useRef(active);
  useEffect(() => {
    callbacksRef.current = { onStart, onSend, onDiscard, onHint };
    enabledRef.current = active;
  });

  const gestureRef = useRef<VoiceHoldGesture | null>(null);
  const unbindRef = useRef<(() => void) | null>(null);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<VoiceHoldState>(VOICE_HOLD_IDLE_STATE);
  const stateRef = useRef(state);

  const applyState = useCallback((next: VoiceHoldState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const syncUi = useCallback(() => {
    const gesture = gestureRef.current;
    if (!gesture) {
      if (stateRef.current.phase !== 'idle') applyState(VOICE_HOLD_IDLE_STATE);
      return;
    }
    const next: VoiceHoldState = {
      phase: gesture.locked ? 'locked' : 'holding',
      cancelArmed: !gesture.locked && gesture.leftPx >= VOICE_HOLD_CANCEL_PX,
      lockArmed: gesture.locked,
      cancelProgress: gesture.locked ? 0 : clamp01(gesture.leftPx / VOICE_HOLD_CANCEL_PX),
      lockProgress: clamp01(gesture.upPx / VOICE_HOLD_LOCK_PX),
    };
    const prev = stateRef.current;
    if (
      prev.phase !== next.phase ||
      prev.cancelArmed !== next.cancelArmed ||
      prev.lockArmed !== next.lockArmed ||
      Math.abs(prev.cancelProgress - next.cancelProgress) > 0.02 ||
      Math.abs(prev.lockProgress - next.lockProgress) > 0.02
    ) {
      applyState(next);
    }
  }, [applyState]);

  const detach = useCallback(() => {
    unbindRef.current?.();
    unbindRef.current = null;
  }, []);

  const clearPendingTimer = useCallback(() => {
    if (pendingTimerRef.current === null) return;
    clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
  }, []);

  const finalize = useCallback(
    (systemCancel: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      detach();
      clearPendingTimer();
      applyState(VOICE_HOLD_IDLE_STATE);

      // Замок: отпускание/сбой жеста не завершают запись — панель остаётся.
      if (gesture.locked) return;

      const callbacks = callbacksRef.current;
      const elapsed = Date.now() - gesture.startedAt;
      if (systemCancel || gesture.leftPx >= VOICE_HOLD_CANCEL_PX) {
        vibrateHold(18);
        callbacks.onDiscard();
        return;
      }
      // Разрешение микрофона ещё спрашивается: не отправляем пустую запись.
      if (gesture.status === 'pending') {
        callbacks.onDiscard();
        if (elapsed < VOICE_HOLD_TAP_MS) callbacks.onHint();
        return;
      }
      if (gesture.status !== 'ready') return;
      if (elapsed < VOICE_HOLD_TAP_MS) {
        callbacks.onDiscard();
        callbacks.onHint();
        return;
      }
      void callbacks.onSend();
    },
    [applyState, clearPendingTimer, detach],
  );

  const onMove = useCallback(
    (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const wasCancelArmed = !gesture.locked && gesture.leftPx >= VOICE_HOLD_CANCEL_PX;
      gesture.leftPx = Math.max(0, gesture.startX - event.clientX);
      gesture.upPx = Math.max(0, gesture.startY - event.clientY);
      if (!gesture.locked && gesture.upPx >= VOICE_HOLD_LOCK_PX) {
        gesture.locked = true;
        vibrateHold(14);
      }
      if (!wasCancelArmed && !gesture.locked && gesture.leftPx >= VOICE_HOLD_CANCEL_PX) {
        vibrateHold(10);
      }
      syncUi();
    },
    [syncUi],
  );

  const onUp = useCallback(
    (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      finalize(false);
    },
    [finalize],
  );

  const onCancel = useCallback(
    (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      finalize(true);
    },
    [finalize],
  );

  const onBlur = useCallback(() => {
    if (gestureRef.current) finalize(true);
  }, [finalize]);

  const attach = useCallback(() => {
    detach();
    unbindRef.current = bindVoiceHoldWindowListeners({
      onMove,
      onUp,
      onCancel,
      onBlur,
    });
  }, [detach, onBlur, onCancel, onMove, onUp]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabledRef.current || gestureRef.current) return;
      // Мультитач: второй палец не запускает вторую запись.
      if (event.isPrimary === false) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      // Гасим выделение/контекстное меню длинного нажатия и синтетический клик.
      event.preventDefault();
      const gesture: VoiceHoldGesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startedAt: Date.now(),
        leftPx: 0,
        upPx: 0,
        locked: false,
        status: 'pending',
      };
      gestureRef.current = gesture;
      syncUi();
      attach();

      // Страховка на случай, если системный диалог доступа к микрофону не
      // пришлёт ни pointerup, ни pointercancel: жест не должен зависнуть.
      clearPendingTimer();
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null;
        if (gestureRef.current === gesture && gesture.status === 'pending' && !gesture.locked) {
          finalize(true);
        }
      }, 20_000);

      const callbacks = callbacksRef.current;
      let started: Promise<boolean>;
      try {
        started = callbacks.onStart();
      } catch {
        gesture.status = 'failed';
        clearPendingTimer();
        return;
      }
      void started
        .then((ok) => {
          gesture.status = ok ? 'ready' : 'failed';
          if (gestureRef.current === gesture) clearPendingTimer();
        })
        .catch(() => {
          gesture.status = 'failed';
          if (gestureRef.current === gesture) clearPendingTimer();
        });
    },
    [attach, clearPendingTimer, finalize, syncUi],
  );

  const onClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!enabledRef.current) return;
    // detail > 0 — клик после pointer-жеста (уже обработан); 0 — клавиатура/скринридер.
    if (event.detail > 0) return;
    void callbacksRef.current.onStart();
  }, []);

  const onContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (enabledRef.current) event.preventDefault();
  }, []);

  useEffect(() => {
    return () => {
      detach();
      clearPendingTimer();
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (gesture && !gesture.locked) callbacksRef.current.onDiscard();
    };
  }, [clearPendingTimer, detach]);

  useEffect(() => {
    if (!active && gestureRef.current) finalize(true);
  }, [active, finalize]);

  return {
    enabled: active,
    state,
    handlers: { onPointerDown, onClick, onContextMenu },
  };
}
