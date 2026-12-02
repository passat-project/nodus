import { VOICE_SPEEDS, type VoicePlaybackSpeed } from './voice-format.js';

/**
 * Типы и чистые хелперы глобального плеера голосовых сообщений (#1172):
 * вынесены из `voice-player-store.ts` (I5).
 */

const SPEED_STORAGE_KEY = 'nodus-voice-speed-v1';

/** Описание голосового трека для глобального плеера и очереди автоперехода. */
export interface VoiceTrack {
  messageId: string;
  attachmentId: string;
  conversationId: string;
  threadRootId: string | null;
  authorName: string;
  url: string;
  durationMs: number;
  waveform: number[] | null;
}

/** Состояние и действия Zustand-стора глобального плеера голосовых. */
export interface VoicePlayerState {
  active: VoiceTrack | null;
  queue: VoiceTrack[];
  playing: boolean;
  loading: boolean;
  error: string | null;
  currentTimeMs: number;
  durationMs: number;
  playbackRate: VoicePlaybackSpeed;
  /** Запомненная позиция (мс) по `attachmentId` — возврат к недослушанному. */
  positions: Record<string, number>;
  /** Запустить/поставить на паузу трек; при смене — сохранить позицию старого. */
  toggle: (
    track: VoiceTrack,
    queue?: VoiceTrack[],
    onFirstStart?: (track: VoiceTrack) => void,
  ) => void;
  /** Перемотать трек (работает на активном, на паузе и на неактивном треке). */
  seek: (attachmentId: string, timeMs: number) => void;
  /** Переключить на предыдущее голосовое в очереди беседы. */
  playPrev: () => void;
  /** Переключить на следующее голосовое в очереди беседы. */
  playNext: () => void;
  /** Переключить скорость по кругу: 1× → 1.5× → 2× → 1×. */
  cycleSpeed: () => void;
  /** Поставить текущее воспроизведение на паузу (например, перед записью). */
  pause: () => void;
  /** Полностью закрыть плеер и остановить звук. */
  stop: () => void;
  /** Остановить плеер и вычистить очередь, если удалили сообщение. */
  stopIfMessage: (messageId: string) => void;
  /** Остановить плеер и вычистить очередь при исключении из беседы (security #1172). */
  stopIfConversation: (conversationId: string) => void;
}

/** Чтение сохранённой скорости воспроизведения из localStorage. */
export function readSavedSpeed(): VoicePlaybackSpeed {
  try {
    const raw = window.localStorage.getItem(SPEED_STORAGE_KEY);
    const parsed = Number(raw);
    if (VOICE_SPEEDS.includes(parsed as VoicePlaybackSpeed)) {
      return parsed as VoicePlaybackSpeed;
    }
  } catch {
    // localStorage может быть недоступен в приватном режиме.
  }
  return 1;
}

/** Сохранение выбранной скорости воспроизведения в localStorage. */
export function saveSpeed(speed: VoicePlaybackSpeed): void {
  try {
    window.localStorage.setItem(SPEED_STORAGE_KEY, String(speed));
  } catch {
    // Не критично.
  }
}

/** Очистка активного трека, очереди и позиций по предикату (удаление / исключение). */
export function pruneVoiceTracks(
  state: VoicePlayerState,
  set: (partial: Partial<VoicePlayerState>) => void,
  match: (track: VoiceTrack) => boolean,
): void {
  const removedIds = new Set<string>();
  const activeMatched = state.active !== null && match(state.active);
  if (activeMatched && state.active) removedIds.add(state.active.attachmentId);
  const nextQueue = state.queue.filter((item) => {
    if (!match(item)) return true;
    removedIds.add(item.attachmentId);
    return false;
  });
  if (removedIds.size === 0) return;
  const nextPositions = { ...state.positions };
  for (const id of removedIds) delete nextPositions[id];
  if (activeMatched) {
    state.stop();
    set({ positions: nextPositions });
  } else {
    set({ queue: nextQueue, positions: nextPositions });
  }
}
