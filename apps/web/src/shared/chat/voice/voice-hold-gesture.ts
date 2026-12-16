/**
 * Константы и типы жеста удержания микрофона (#1301): вынесены из хука,
 * чтобы файл хука оставался в бюджете I5.
 */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';

import { MIN_VOICE_DURATION_MS } from './voice-format.js';

/** Свайп влево на это расстояние (CSS px) взводит отмену. */
export const VOICE_HOLD_CANCEL_PX = 96;
/** Свайп вверх на это расстояние (CSS px) закрепляет запись — к чипу замка над микрофоном. */
export const VOICE_HOLD_LOCK_PX = 40;
/** Отпускание раньше этого времени (мс) до старта записи считается случайным тапом. */
export const VOICE_HOLD_TAP_MS = 280;
/** Минимальная длительность записи для отправки по удержанию — общий порог с движком. */
export const VOICE_HOLD_MIN_RECORD_MS = MIN_VOICE_DURATION_MS;

export type VoiceHoldPhase = 'idle' | 'holding' | 'locked';

export interface VoiceHoldState {
  phase: VoiceHoldPhase;
  /** Свайп влево дошёл до порога — отпускание отменит запись. */
  cancelArmed: boolean;
  /** Запись закреплена свайпом вверх. */
  lockArmed: boolean;
  /** Сдвиг пальца влево от точки старта (CSS px) — слайдер отмены следует за ним. */
  leftPx: number;
  /** Сдвиг пальца вверх от точки старта (CSS px) — чип замка подтягивается к пальцу. */
  upPx: number;
}

export const VOICE_HOLD_IDLE_STATE: VoiceHoldState = {
  phase: 'idle',
  cancelArmed: false,
  lockArmed: false,
  leftPx: 0,
  upPx: 0,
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
  /** Момент фактического старта MediaRecorder (после getUserMedia), мс. */
  readyAt: number | null;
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
