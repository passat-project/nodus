import { create } from 'zustand';

import { registerSessionReset } from '../../session-reset.js';
import { nextVoiceSpeed, VOICE_SPEEDS, type VoicePlaybackSpeed } from './voice-format.js';

/**
 * Глобальный аудиоплеер голосовых сообщений (#1172, модель Signal/Telegram):
 * единственный `HTMLAudioElement` на всё приложение — одновременно играет
 * строго одно голосовое, воспроизведение не обрывается при прокрутке,
 * вводе текста или переключении чатов, запоминаются позиция по каждому
 * вложению и выбранная скорость (1× / 1.5× / 2×), а по завершении трека
 * автоматически запускается следующее голосовое из очереди беседы.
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

interface VoicePlayerState {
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

function readSavedSpeed(): VoicePlaybackSpeed {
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

function saveSpeed(speed: VoicePlaybackSpeed): void {
  try {
    window.localStorage.setItem(SPEED_STORAGE_KEY, String(speed));
  } catch {
    // Не критично.
  }
}

let sharedAudio: HTMLAudioElement | null = null;
let onTrackStartHook: ((track: VoiceTrack) => void) | null = null;

function ensureAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (sharedAudio) return sharedAudio;

  const audio = new Audio();
  audio.preload = 'metadata';

  audio.addEventListener('timeupdate', () => {
    const state = useVoicePlayerStore.getState();
    if (!state.active) return;
    const ms = Math.round(audio.currentTime * 1000);
    const realDuration =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.round(audio.duration * 1000)
        : state.durationMs;
    useVoicePlayerStore.setState({
      currentTimeMs: ms,
      durationMs: Math.max(realDuration, state.active.durationMs),
      positions: { ...state.positions, [state.active.attachmentId]: ms },
    });
  });

  audio.addEventListener('loadedmetadata', () => {
    const state = useVoicePlayerStore.getState();
    if (!state.active) return;
    const metaMs =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.round(audio.duration * 1000)
        : state.active.durationMs;
    useVoicePlayerStore.setState({ durationMs: Math.max(metaMs, state.active.durationMs) });
  });

  audio.addEventListener('playing', () => {
    useVoicePlayerStore.setState({ playing: true, loading: false, error: null });
  });

  audio.addEventListener('waiting', () => {
    useVoicePlayerStore.setState({ loading: true });
  });

  audio.addEventListener('pause', () => {
    useVoicePlayerStore.setState({ playing: false, loading: false });
  });

  audio.addEventListener('error', () => {
    useVoicePlayerStore.setState({
      playing: false,
      loading: false,
      error: 'load_failed',
    });
  });

  audio.addEventListener('ended', () => {
    const state = useVoicePlayerStore.getState();
    const finished = state.active;
    if (!finished) return;
    const nextPositions = { ...state.positions };
    delete nextPositions[finished.attachmentId];

    // Автопереход к следующему голосовому в очереди той же беседы.
    const idx = state.queue.findIndex((item) => item.attachmentId === finished.attachmentId);
    const nextTrack = idx >= 0 ? state.queue[idx + 1] : undefined;
    if (nextTrack) {
      useVoicePlayerStore.setState({ positions: nextPositions });
      useVoicePlayerStore.getState().toggle(nextTrack, state.queue, onTrackStartHook ?? undefined);
      return;
    }
    useVoicePlayerStore.setState({
      playing: false,
      loading: false,
      currentTimeMs: 0,
      positions: nextPositions,
    });
  });

  sharedAudio = audio;
  return audio;
}

export const useVoicePlayerStore = create<VoicePlayerState>((set, get) => ({
  active: null,
  queue: [],
  playing: false,
  loading: false,
  error: null,
  currentTimeMs: 0,
  durationMs: 0,
  playbackRate: readSavedSpeed(),
  positions: {},

  toggle(track, queue, onFirstStart) {
    const state = get();
    const audio = ensureAudio();
    if (!audio) return;

    if (onFirstStart) onTrackStartHook = onFirstStart;

    const isSame = state.active?.attachmentId === track.attachmentId;
    if (isSame) {
      if (state.playing) {
        audio.pause();
        set({ playing: false, loading: false });
        return;
      }
      audio.playbackRate = state.playbackRate;
      set({ loading: true, error: null });
      void audio
        .play()
        .then(() => onFirstStart?.(track))
        .catch(() => set({ playing: false, loading: false, error: 'load_failed' }));
      return;
    }

    // Сохраняем позицию предыдущего трека перед переключением.
    const nextPositions = { ...state.positions };
    if (state.active) {
      audio.pause();
      if (state.currentTimeMs > 0 && state.currentTimeMs < state.durationMs - 400) {
        nextPositions[state.active.attachmentId] = state.currentTimeMs;
      }
    }

    const resumeMs = nextPositions[track.attachmentId] ?? 0;
    const effectiveDuration = Math.max(track.durationMs, 0);
    set({
      active: track,
      queue: queue ?? state.queue,
      playing: false,
      loading: true,
      error: null,
      currentTimeMs: resumeMs,
      durationMs: effectiveDuration,
      positions: nextPositions,
    });

    audio.src = track.url;
    audio.playbackRate = state.playbackRate;
    if (resumeMs > 0) {
      const seekSec = resumeMs / 1000;
      const applyResume = () => {
        try {
          audio.currentTime = seekSec;
        } catch {
          // Игнорируем до загрузки метаданных.
        }
      };
      audio.addEventListener('loadedmetadata', applyResume, { once: true });
    }
    void audio
      .play()
      .then(() => {
        onFirstStart?.(track);
      })
      .catch(() => {
        set({ playing: false, loading: false, error: 'load_failed' });
      });
  },

  seek(attachmentId, timeMs) {
    const state = get();
    const clamped = Math.max(0, Math.round(timeMs));
    const nextPositions = { ...state.positions, [attachmentId]: clamped };
    if (state.active?.attachmentId !== attachmentId) {
      set({ positions: nextPositions });
      return;
    }
    const maxMs = Math.max(state.durationMs, state.active.durationMs);
    const bounded = maxMs > 0 ? Math.min(clamped, maxMs) : clamped;
    const audio = ensureAudio();
    if (audio && Number.isFinite(bounded / 1000)) {
      try {
        audio.currentTime = bounded / 1000;
      } catch {
        // Поток ещё не готов — позиция сохранена в состоянии.
      }
    }
    set({
      currentTimeMs: bounded,
      positions: { ...nextPositions, [attachmentId]: bounded },
    });
  },

  playPrev() {
    stepQueue(get(), -1);
  },

  playNext() {
    stepQueue(get(), 1);
  },

  cycleSpeed() {
    const next = nextVoiceSpeed(get().playbackRate);
    saveSpeed(next);
    const audio = ensureAudio();
    if (audio) audio.playbackRate = next;
    set({ playbackRate: next });
  },

  pause() {
    const audio = ensureAudio();
    if (audio) audio.pause();
    set({ playing: false, loading: false });
  },

  stop() {
    const audio = ensureAudio();
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    onTrackStartHook = null;
    set({
      active: null,
      queue: [],
      playing: false,
      loading: false,
      error: null,
      currentTimeMs: 0,
      durationMs: 0,
    });
  },

  stopIfMessage(messageId) {
    pruneTracks(get(), set, (item) => item.messageId === messageId);
  },

  stopIfConversation(conversationId) {
    pruneTracks(get(), set, (item) => item.conversationId === conversationId);
  },
}));

/** Переключение на соседний трек в очереди (кнопки «влево / вправо» в мини-плеере). */
function stepQueue(state: VoicePlayerState, delta: -1 | 1): void {
  if (!state.active) return;
  const idx = state.queue.findIndex((item) => item.attachmentId === state.active?.attachmentId);
  const target = idx >= 0 ? state.queue[idx + delta] : null;
  if (target) state.toggle(target, state.queue, onTrackStartHook ?? undefined);
}

/** Очистка активного трека, очереди и позиций по предикату (удаление / исключение). */
function pruneTracks(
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

// Изоляция сессий на общем ПК (AUD-005, security #1172): выход или смена
// пользователя немедленно останавливает звук, чистит очередь и позиции.
registerSessionReset(() => {
  useVoicePlayerStore.getState().stop();
  useVoicePlayerStore.setState({ positions: {} });
});

/** Сброс синглтона HTMLAudioElement для изоляции unit-тестов. */
export function resetVoiceAudioForTests(): void {
  sharedAudio = null;
  onTrackStartHook = null;
}
