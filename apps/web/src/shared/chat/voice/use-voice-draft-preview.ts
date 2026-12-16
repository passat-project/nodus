import { useCallback, useEffect, useRef, useState } from 'react';

import { useVoicePlayerStore } from './voice-player-store.js';
import type { VoiceRecordingDraft } from './voice-recorder-engine.js';

/**
 * Локальное предпрослушивание черновика голосового в композере (#1172/#1301):
 * один `<audio>` на черновик, синхронизация `playing/currentMs`, пауза
 * глобального плеера при старте, чтобы озвучка не накладывалась на запись.
 */
export function useVoiceDraftPreview(draft: VoiceRecordingDraft) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);

  useEffect(() => {
    const audio = new Audio(draft.objectUrl);
    audioRef.current = audio;
    const onTime = () => setCurrentMs(Math.round(audio.currentTime * 1000));
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      setCurrentMs(0);
    };
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('playing', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('playing', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audioRef.current = null;
      setPlaying(false);
      setCurrentMs(0);
    };
  }, [draft.objectUrl]);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      // Пауза глобального плеера, чтобы предпрослушивание не накладывалось на чужое аудио.
      useVoicePlayerStore.getState().pause();
      void audio.play().catch(() => setPlaying(false));
    } else {
      audio.pause();
    }
  }, []);

  const seek = useCallback(
    (fraction: number) => {
      const audio = audioRef.current;
      const targetMs = Math.round(fraction * draft.durationMs);
      setCurrentMs(targetMs);
      if (audio && Number.isFinite(targetMs / 1000)) {
        try {
          audio.currentTime = targetMs / 1000;
        } catch {
          // Аудио ещё не загрузило метаданные.
        }
      }
    },
    [draft.durationMs],
  );

  return { playing, currentMs, toggle, seek, pause };
}
