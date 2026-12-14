/**
 * Константы и типы жеста удержания микрофона (#1301): вынесены из хука,
 * чтобы файл хука оставался в бюджете I5.
 */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';

/** Свайп влево на это расстояние (CSS px) взводит отмену. */
export const VOICE_HOLD_CANCEL_PX = 96;
/** Свайп вверх на это расстояние (CSS px) закрепляет запись. */
export const VOICE_HOLD_LOCK_PX = 64;
/** Отпускание раньше этого времени (мс) считается случайным тапом. */
export const VOICE_HOLD_TAP_MS = 280;

export type VoiceHoldPhase = 'idle' | 'holding' | 'locked';

export interface VoiceHoldState {
  phase: VoiceHoldPhase;
  /** Свайп влево дошёл до порога — отпускание отменит запись. */
  cancelArmed: boolean;
  /** Запись закреплена свайпом вверх. */
  lockArmed: boolean;
}

export const VOICE_HOLD_IDLE_STATE: VoiceHoldState = {
  phase: 'idle',
  cancelArmed: false,
  lockArmed: false,
};

export interface VoiceHoldGesture {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
  leftPx: number;
  upPx: number;
  locked: boolean;
  status: 'pending' | 'ready' | 'failed';
}

export interface VoiceHoldHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
}

export interface VoiceHoldBinding {
  enabled: boolean;
  state: VoiceHoldState;
  handlers: VoiceHoldHandlers;
}

/** Короткая тактильная отдача жеста; на iOS API нет — молча пропускаем. */
export function vibrateHold(ms: number): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(ms);
  } catch {
    // Вибрация — необязательная обратная связь.
  }
}
