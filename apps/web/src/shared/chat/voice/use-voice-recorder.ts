import { useCallback, useEffect, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { isTabMounted, useTabId } from '../../lib/tab-context.js';
import { onTabDispose, setTabDirty } from '../../lib/tab-dirty-registry.js';
import { isTabHiddenInActivity } from '../../lib/tab-scoped-store.js';
import {
  VoiceRecorderEngine,
  type FinishedVoiceRecording,
  type VoiceRecorderErrorCode,
  type VoiceRecordingDraft,
} from './voice-recorder-engine.js';
import { useVoicePlayerStore } from './voice-player-store.js';

/**
 * Хук управления записью голосового сообщения в композере (#1172):
 * режимы `idle → recording ⇄ paused → uploading`, освобождение микрофона на
 * паузе и при смене беседы, тосты ошибок и автопауза глобального плеера.
 */

export type VoiceRecorderMode = 'idle' | 'recording' | 'paused' | 'uploading';

const LIVE_BARS_LIMIT = 180;

function showMicErrorToast(code: VoiceRecorderErrorCode): void {
  if (code === 'denied') toast.error(ui.chat.voiceMicDenied);
  else if (code === 'not-found') toast.error(ui.chat.voiceMicNotFound);
  else if (code === 'unsupported') toast.error(ui.chat.voiceMicUnsupported);
  else if (code === 'too-short') toast.info(ui.chat.voiceTooShort);
  else toast.error(ui.chat.voiceMicError);
}

export interface UseVoiceRecorderResult {
  mode: VoiceRecorderMode;
  durationMs: number;
  liveLevels: number[];
  draft: VoiceRecordingDraft | null;
  /** Старт записи; `true` — микрофон реально пишет (запрос доступа не отменён). */
  start: () => Promise<boolean>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  discard: () => void;
  /** Собрать File без удаления черновика (для безопасного ретрая при сбое загрузки). */
  prepareFinish: () => Promise<FinishedVoiceRecording | null>;
  finish: () => Promise<FinishedVoiceRecording | null>;
  setUploading: (value: boolean) => void;
}

export function useVoiceRecorder(
  resetKey: string,
  maxDurationMs?: number,
  maxDurationNotice?: string,
): UseVoiceRecorderResult {
  const tabId = useTabId();
  const dirtySourceId = `voice-draft:${resetKey}`;
  const engineRef = useRef<VoiceRecorderEngine | null>(null);
  const [mode, setMode] = useState<VoiceRecorderMode>('idle');
  const [durationMs, setDurationMs] = useState(0);
  const [liveLevels, setLiveLevels] = useState<number[]>([]);
  const [draft, setDraft] = useState<VoiceRecordingDraft | null>(null);

  // Номер сессии старта: пока ждём доступ к микрофону, жест удержания мог
  // отпустить/отменить — тогда поздний getUserMedia не должен включать запись.
  const startSeqRef = useRef(0);
  /** Поколение операции: discard/start инвалидируют незавершённый prepareFinish. */
  const operationRef = useRef(0);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const pauseRef = useRef<() => Promise<void>>(() => Promise.resolve());

  const getEngine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new VoiceRecorderEngine();
    }
    return engineRef.current;
  }, []);

  const discard = useCallback(() => {
    operationRef.current += 1;
    startSeqRef.current += 1;
    engineRef.current?.discard();
    setTabDirty(tabId, dirtySourceId, false);
    setMode('idle');
    setDurationMs(0);
    setLiveLevels([]);
    setDraft(null);
  }, [dirtySourceId, tabId]);

  // Смена беседы (resetKey), скрытие вкладки в `<Activity mode="hidden">` или реальный unmount:
  // - при скрытии `<Activity>` (`isTabHiddenInActivity(tabId)`): аккуратно ставим запись на
  //   паузу (отпуская микрофон и сохраняя черновик, #1992 Сценарий 3), НЕ сбрасывая dirty;
  // - при реальном unmount внутри активной вкладки (уход из чата / закрытие слайдера) или
  //   закрытии/усыплении вкладки: освобождаем микрофон, objectURL и снимаем dirty.
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      const prevDirtySource = `voice-draft:${prevResetKeyRef.current}`;
      setTabDirty(tabId, prevDirtySource, false);
      prevResetKeyRef.current = resetKey;
      discard();
    }
    return () => {
      if (isTabHiddenInActivity(tabId)) {
        if (modeRef.current === 'recording') {
          void pauseRef.current();
        } else if (modeRef.current === 'idle') {
          // Если пользователь переключил вкладку, пока шёл запрос `getUserMedia`,
          // отменяем незавершённый старт, чтобы микрофон не включился в фоне (#1992).
          startSeqRef.current += 1;
          engineRef.current?.discard();
        }
        return;
      }
      operationRef.current += 1;
      startSeqRef.current += 1;
      engineRef.current?.discard();
      setTabDirty(tabId, dirtySourceId, false);
    };
  }, [dirtySourceId, discard, resetKey, tabId]);

  // Регистрация окончательной очистки движка при закрытии/усыплении уже скрытой вкладки (#1992).
  // Снимаем регистрацию при реальном unmount (`!isTabHiddenInActivity(tabId)`), чтобы колбэки не копились.
  const disposeRegRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!isTabMounted(tabId)) return;
    if (!disposeRegRef.current) {
      disposeRegRef.current = onTabDispose(tabId, () => {
        operationRef.current += 1;
        startSeqRef.current += 1;
        engineRef.current?.discard();
        disposeRegRef.current = null;
      });
    }
    return () => {
      if (!isTabHiddenInActivity(tabId) && disposeRegRef.current) {
        disposeRegRef.current();
        disposeRegRef.current = null;
      }
    };
  }, [tabId]);

  const startSegment = useCallback(async (): Promise<boolean> => {
    // Ставим глобальный плеер на паузу, чтобы звук динамика не попадал в микрофон.
    useVoicePlayerStore.getState().pause();
    operationRef.current += 1;
    const seq = ++startSeqRef.current;
    const engine = getEngine();
    try {
      await engine.start({
        onTick: (elapsed, level) => {
          if (seq !== startSeqRef.current) return;
          setDurationMs(elapsed);
          setLiveLevels((prev) => {
            const next = [...prev, level];
            return next.length > LIVE_BARS_LIMIT ? next.slice(next.length - LIVE_BARS_LIMIT) : next;
          });
        },
        onMaxDurationReached: (pausedDraft) => {
          if (seq !== startSeqRef.current) return;
          setDraft(pausedDraft);
          setDurationMs(pausedDraft.durationMs);
          setTabDirty(tabId, dirtySourceId, true);
          setMode('paused');
          toast.info(maxDurationNotice ?? ui.chat.voiceMaxDuration);
        },
        onError: (code) => {
          if (seq !== startSeqRef.current) return;
          showMicErrorToast(code);
          discard();
        },
        ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
      });
      // Запись отменили/перезапустили или вкладка ушла в фон, пока браузер спрашивал микрофон.
      if (seq !== startSeqRef.current || isTabHiddenInActivity(tabId)) {
        engine.discard();
        return false;
      }
      setMode('recording');
      return true;
    } catch (error) {
      if (seq !== startSeqRef.current) return false;
      const code = (error instanceof Error ? error.message : 'error') as VoiceRecorderErrorCode;
      showMicErrorToast(code);
      if (modeRef.current !== 'paused') {
        discard();
      }
      return false;
    }
  }, [dirtySourceId, discard, getEngine, maxDurationMs, maxDurationNotice, tabId]);

  const start = useCallback(async (): Promise<boolean> => {
    getEngine().discard();
    setDraft(null);
    setDurationMs(0);
    setLiveLevels([]);
    return startSegment();
  }, [getEngine, startSegment]);

  const pause = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const operation = operationRef.current;
    const pausedDraft = await engine.pause();
    // Запись отменена или сменилась беседа во время декодирования/склейки (#1711).
    if (operation !== operationRef.current) return;
    if (!pausedDraft) {
      discard();
      return;
    }
    setDraft(pausedDraft);
    setDurationMs(pausedDraft.durationMs);
    setTabDirty(tabId, dirtySourceId, true);
    setMode('paused');
  }, [dirtySourceId, discard, tabId]);
  pauseRef.current = pause;

  const resume = useCallback(async () => {
    await startSegment();
  }, [startSegment]);

  const prepareFinish = useCallback(async (): Promise<FinishedVoiceRecording | null> => {
    const engine = engineRef.current;
    if (!engine) return null;
    const operation = operationRef.current;
    try {
      const { recording, draft: readyDraft } = await engine.prepareFinished();
      if (operation !== operationRef.current) return null;
      // Сохраняем черновик в состоянии на время загрузки: при сбое сети запись не теряется.
      // Режим «отправляем» не сбрасываем в паузу: иначе UI мигает черновиком
      // на время декодирования/загрузки (#1301).
      setDraft(readyDraft);
      setDurationMs(readyDraft.durationMs);
      setMode((prev) => (prev === 'uploading' ? prev : 'paused'));
      return recording;
    } catch (error) {
      if (operation !== operationRef.current) return null;
      const code = (error instanceof Error ? error.message : 'error') as VoiceRecorderErrorCode;
      showMicErrorToast(code);
      if (code === 'too-short') {
        discard();
      }
      return null;
    }
  }, [discard]);

  const finish = useCallback(async (): Promise<FinishedVoiceRecording | null> => {
    const recording = await prepareFinish();
    if (!recording) return null;
    discard();
    return recording;
  }, [discard, prepareFinish]);

  const setUploading = useCallback((value: boolean) => {
    setMode((prev) => (value ? 'uploading' : prev === 'uploading' ? 'paused' : prev));
  }, []);

  return {
    mode,
    durationMs,
    liveLevels,
    draft,
    start,
    pause,
    resume,
    discard,
    prepareFinish,
    finish,
    setUploading,
  };
}
