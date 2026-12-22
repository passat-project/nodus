/**
 * Типы и классификатор ошибок микрофона для `VoiceRecorderEngine` (#1172, I5).
 */

export type VoiceRecorderErrorCode = 'denied' | 'not-found' | 'unsupported' | 'too-short' | 'error';

/** Готовый черновик голосового на паузе (для голосовой строки композера). */
export interface VoiceRecordingDraft {
  blob: Blob;
  objectUrl: string;
  mime: string;
  ext: string;
  durationMs: number;
  waveform: number[];
}

/** Финальный результат записи, готовый к загрузке на сервер. */
export interface FinishedVoiceRecording {
  file: File;
  durationMs: number;
  waveform: number[];
}

export interface RecorderCallbacks {
  /** Обновление длительности и нового столбика живой волны (~12 раз/с). */
  onTick: (durationMs: number, liveLevel: number) => void;
  /** Достигнут потолок — движок автоматически перешёл на паузу. */
  onMaxDurationReached: (draft: VoiceRecordingDraft) => void;
  /** Сбой во время записи. */
  onError: (code: VoiceRecorderErrorCode) => void;
  /** Индивидуальный потолок записи (по умолчанию `MAX_VOICE_DURATION_MS`). */
  maxDurationMs?: number;
}

/** Классификация ошибки `getUserMedia` для показа точного сообщения пользователю. */
export function classifyMicError(error: unknown): VoiceRecorderErrorCode {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return 'denied';
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return 'not-found';
    }
  }
  return 'error';
}
