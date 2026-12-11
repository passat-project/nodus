import { create } from 'zustand';

import { registerSessionReset } from '../../session-reset.js';
import { nextVoiceSpeed } from './voice-format.js';
import {
  pruneVoiceTracks,
  readSavedSpeed,
  saveSpeed,
  type VoicePlayerState,
  type VoiceTrack,
} from './voice-player-helpers.js';

export type { VoiceTrack } from './voice-player-helpers.js';

/**
 * Глобальный аудиоплеер голосовых сообщений (#1172, модель Signal/Telegram):
 * единственный `HTMLAudioElement` на всё приложение — одновременно играет
 * строго одно голосовое, запоминаются позиция по каждому вложению и выбранная
 * скорость (1× / 1.5× / 2×), а по завершении трека автоматически запускается
 * следующее голосовое из очереди беседы.
 */

let sharedAudio: HTMLAudioElement | null = null;
let onTrackStartHook: ((track: VoiceTrack) => void) | null = null;
let waitingTimer: ReturnType<typeof setTimeout> | null = null;

/** Порог показа спиннера буферизации (мс): гасит 1-кадровое мигание на новом треке. */
const LOADING_DELAY_MS = 250;

function clearWaitingTimer(): void {
  if (waitingTimer !== null) {
    clearTimeout(waitingTimer);
    waitingTimer = null;
  }
}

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
    clearWaitingTimer();
    useVoicePlayerStore.setState({ playing: true, loading: false, error: null });
  });

  audio.addEventListener('waiting', () => {
    clearWaitingTimer();
    waitingTimer = setTimeout(() => {
      waitingTimer = null;
      if (useVoicePlayerStore.getState().active) {
        useVoicePlayerStore.setState({ loading: true });
      }
    }, LOADING_DELAY_MS);
  });

  audio.addEventListener('pause', () => {
    clearWaitingTimer();
    useVoicePlayerStore.setState({ playing: false, loading: false });
  });

  audio.addEventListener('error', () => {
    clearWaitingTimer();
    useVoicePlayerStore.setState({
      playing: false,
      loading: false,
      error: 'load_failed',
    });
  });

  audio.addEventListener('ended', () => {
    clearWaitingTimer();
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
    // Канон Telegram: после завершения последнего голосового в очереди мини-плеер закрывается.
    useVoicePlayerStore.setState({ positions: nextPositions });
    useVoicePlayerStore.getState().stop();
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
      // Оптимистично переходим сразу в playing без 1-кадрового мигания спиннера;
      // спиннер покажется только при реальной буферизации (событие `waiting`).
      set({ playing: true, loading: false, error: null });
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
      playing: true,
      loading: false,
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
    clearWaitingTimer();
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
    pruneVoiceTracks(get(), set, (item) => item.messageId === messageId);
  },

  stopIfConversation(conversationId) {
    pruneVoiceTracks(get(), set, (item) => item.conversationId === conversationId);
  },
}));

/** Переключение на соседний трек в очереди (кнопки «влево / вправо» в мини-плеере). */
function stepQueue(state: VoicePlayerState, delta: -1 | 1): void {
  if (!state.active) return;
  const idx = state.queue.findIndex((item) => item.attachmentId === state.active?.attachmentId);
  const target = idx >= 0 ? state.queue[idx + delta] : null;
  if (target) state.toggle(target, state.queue, onTrackStartHook ?? undefined);
}

// Изоляция сессий на общем ПК (AUD-005, security #1172): выход или смена
// пользователя немедленно останавливает звук, чистит очередь и позиции.
registerSessionReset(() => {
  useVoicePlayerStore.getState().stop();
  useVoicePlayerStore.setState({ positions: {} });
});

/** Сброс синглтона HTMLAudioElement для изоляции unit-тестов. */
export function resetVoiceAudioForTests(): void {
  clearWaitingTimer();
  sharedAudio = null;
  onTrackStartHook = null;
}
