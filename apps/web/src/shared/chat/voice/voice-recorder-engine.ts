import {
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  mergeAudioSegments,
  selectVoiceMimeType,
} from './voice-format.js';

/**
 * Движок записи голосовых сообщений (#1172): инкапсулирует MediaRecorder,
 * Web Audio AnalyserNode (честная громкость речи через time-domain RMS),
 * освобождение микрофона на паузе, склейку дозаписи и лимит 10 минут.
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

export class VoiceRecorderEngine {
  private mediaStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private chunks: Blob[] = [];
  private segments: Blob[] = [];
  private liveLevels: number[] = [];
  private accumulatedMs = 0;
  private segmentStartedAt = 0;
  private mime = 'audio/webm';
  private draft: VoiceRecordingDraft | null = null;
  private stopping = false;
  /** Текущий потолок записи: 10 мин по умолчанию, 5 мин в режиме распознавания. */
  private maxDurationMs = MAX_VOICE_DURATION_MS;
  /** Монотонный номер сессии записи: отсекает устаревший `getUserMedia` после `discard()` (PERF-08). */
  private sessionSeq = 0;

  /** Запустить запись нового сегмента (с нуля или дозапись после паузы). */
  async start(callbacks: RecorderCallbacks): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      throw new Error('unsupported');
    }
    const picked = selectVoiceMimeType();
    if (!picked) throw new Error('unsupported');

    const seq = ++this.sessionSeq;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      throw new Error(classifyMicError(error), { cause: error });
    }

    // Если пока запрашивали микрофон, запись отменили или перезапустили —
    // сразу закрываем все аудио-треки, чтобы индикатор микрофона не зависал (PERF-08).
    if (seq !== this.sessionSeq) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Игнорируем сбой остановки уже закрытого трека.
        }
      }
      return;
    }

    this.mediaStream = stream;
    this.chunks = [];
    this.stopping = false;
    const options: MediaRecorderOptions = picked.mime
      ? { mimeType: picked.mime, audioBitsPerSecond: 32_000 }
      : { audioBitsPerSecond: 32_000 };
    const recorder = new MediaRecorder(stream, options);
    this.mime = recorder.mimeType || picked.mime || 'audio/webm';
    this.recorder = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };
    recorder.onerror = () => {
      this.cleanupStream();
      callbacks.onError('error');
    };

    this.setupAnalyser(stream);
    this.segmentStartedAt = performance.now();
    this.maxDurationMs = callbacks.maxDurationMs ?? MAX_VOICE_DURATION_MS;
    // Без timeslice: Chromium >=140 пишет seekable WebM с корректной структурой.
    recorder.start();

    this.tickTimer = globalThis.setInterval(() => {
      const elapsed = this.currentDurationMs();
      const level = this.readRmsLevel();
      this.liveLevels.push(level);
      callbacks.onTick(elapsed, level);
      if (elapsed >= this.maxDurationMs && !this.stopping) {
        this.stopping = true;
        void this.pause()
          .then((pausedDraft) => {
            if (pausedDraft) callbacks.onMaxDurationReached(pausedDraft);
          })
          .catch(() => callbacks.onError('error'));
      }
    }, 80);
  }

  /** Текущая накопленная длительность записи в миллисекундах. */
  currentDurationMs(): number {
    if (!this.recorder || this.recorder.state === 'inactive') {
      return this.accumulatedMs;
    }
    return this.accumulatedMs + Math.max(0, Math.round(performance.now() - this.segmentStartedAt));
  }

  /** Поставить запись на паузу, освободить микрофон и вернуть черновик для прослушки. */
  async pause(): Promise<VoiceRecordingDraft | null> {
    if (this.recorder && this.recorder.state !== 'inactive') {
      const segmentBlob = await this.stopCurrentRecorder();
      if (segmentBlob && segmentBlob.size > 0) {
        this.segments.push(segmentBlob);
      }
    }
    if (this.segments.length === 0) return null;

    this.revokeDraftUrl();
    const merged = await mergeAudioSegments(this.segments, this.liveLevels);
    const durationMs = Math.min(
      this.maxDurationMs,
      merged.durationMs ?? Math.max(this.accumulatedMs, 0),
    );
    this.accumulatedMs = durationMs;
    const objectUrl = URL.createObjectURL(merged.blob);
    this.draft = {
      blob: merged.blob,
      objectUrl,
      mime: merged.mime,
      ext: merged.ext,
      durationMs,
      waveform: merged.waveform,
    };
    return this.draft;
  }

  /**
   * Собрать итоговый File для отправки БЕЗ удаления локального черновика (#1172):
   * позволяет сохранить запись при ошибке сети и повторить отправку.
   * Вызывающий обязан вызвать `discard()` после успешной загрузки.
   */
  async prepareFinished(): Promise<{
    recording: FinishedVoiceRecording;
    draft: VoiceRecordingDraft;
  }> {
    const readyDraft =
      this.recorder && this.recorder.state !== 'inactive' ? await this.pause() : this.draft;
    if (!readyDraft || readyDraft.durationMs < MIN_VOICE_DURATION_MS) {
      throw new Error('too-short');
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = new File([readyDraft.blob], `voice-${stamp}.${readyDraft.ext}`, {
      type: readyDraft.mime,
    });
    return {
      recording: {
        file,
        durationMs: readyDraft.durationMs,
        waveform: readyDraft.waveform,
      },
      draft: readyDraft,
    };
  }

  /** Завершить запись (из живого состояния или из паузы), вернуть File и очистить черновик. */
  async finish(): Promise<FinishedVoiceRecording> {
    const { recording } = await this.prepareFinished();
    this.discard();
    return recording;
  }

  /** Полностью сбросить запись, освободить микрофон и удалить локальный черновик. */
  discard(): void {
    // Инвалидируем незавершённый вызов `start()` до освобождения ресурсов (PERF-08).
    this.sessionSeq += 1;
    this.stopTimer();
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.ondataavailable = null;
        this.recorder.onstop = null;
        this.recorder.onerror = null;
        this.recorder.stop();
      } catch {
        // Игнорируем сбой остановки уже закрытого рекордера.
      }
    }
    this.recorder = null;
    this.cleanupStream();
    this.revokeDraftUrl();
    this.chunks = [];
    this.segments = [];
    this.liveLevels = [];
    this.accumulatedMs = 0;
    this.stopping = false;
  }

  private stopCurrentRecorder(): Promise<Blob | null> {
    this.stopTimer();
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') {
      this.cleanupStream();
      return Promise.resolve(null);
    }
    const elapsed = Math.max(0, Math.round(performance.now() - this.segmentStartedAt));
    this.accumulatedMs += elapsed;
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const mime = recorder.mimeType || this.mime || 'audio/webm';
        const blob = this.chunks.length > 0 ? new Blob(this.chunks, { type: mime }) : null;
        this.chunks = [];
        this.recorder = null;
        this.cleanupStream();
        resolve(blob);
      };
      try {
        recorder.stop();
      } catch {
        this.recorder = null;
        this.cleanupStream();
        resolve(null);
      }
    });
  }

  private setupAnalyser(stream: MediaStream): void {
    const Ctor =
      typeof window !== 'undefined'
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!Ctor) return;
    try {
      const ctx = new Ctor();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      this.audioCtx = ctx;
      this.analyser = analyser;
    } catch {
      this.audioCtx = null;
      this.analyser = null;
    }
  }

  private readRmsLevel(): number {
    if (!this.analyser) return 12;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i += 1) {
      const v = data[i] ?? 0;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / data.length);
    // Усиление речи: спокойный голос (~0.05..0.25 RMS) читаемо рисует волну 15..95.
    return Math.max(8, Math.min(100, Math.round(rms * 380)));
  }

  private stopTimer(): void {
    if (this.tickTimer !== null) {
      globalThis.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private cleanupStream(): void {
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
      this.analyser = null;
    }
  }

  private revokeDraftUrl(): void {
    if (this.draft?.objectUrl) {
      URL.revokeObjectURL(this.draft.objectUrl);
    }
    this.draft = null;
  }
}
