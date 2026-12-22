import {
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  mergeAudioSegments,
  selectVoiceMimeType,
} from './voice-format.js';
import {
  classifyMicError,
  type FinishedVoiceRecording,
  type RecorderCallbacks,
  type VoiceRecordingDraft,
} from './voice-recorder.types.js';

export * from './voice-recorder.types.js';

/**
 * Движок записи голосовых сообщений (#1172): инкапсулирует MediaRecorder,
 * Web Audio AnalyserNode (честная громкость речи через time-domain RMS),
 * освобождение микрофона на паузе, склейку дозаписи и лимит 10 минут.
 */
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
  /** Ожидающий резолвер `stopCurrentRecorder()`, чтобы `discard()` и `onerror` не подвешивали промис. */
  private stopWaiter: ((blob: Blob | null) => void) | null = null;
  /** Единственный промис выполняющейся паузы (защита от повторного входа и гонки). */
  private pauseInFlight: Promise<VoiceRecordingDraft | null> | null = null;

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
    const startSeq = this.sessionSeq;
    recorder.onerror = () => {
      this.resolvePendingStop(null);
      this.cleanupStream();
      if (startSeq === this.sessionSeq) {
        callbacks.onError('error');
      }
    };

    this.setupAnalyser(stream);
    this.segmentStartedAt = performance.now();
    this.maxDurationMs = callbacks.maxDurationMs ?? MAX_VOICE_DURATION_MS;
    // Без timeslice: Chromium >=140 пишет seekable WebM с корректной структурой.
    recorder.start();

    this.tickTimer = globalThis.setInterval(() => {
      if (startSeq !== this.sessionSeq) return;
      const elapsed = this.currentDurationMs();
      const level = this.readRmsLevel();
      this.liveLevels.push(level);
      callbacks.onTick(elapsed, level);
      if (elapsed >= this.maxDurationMs && !this.stopping) {
        this.stopping = true;
        void this.pause()
          .then((pausedDraft) => {
            if (startSeq === this.sessionSeq && pausedDraft) {
              callbacks.onMaxDurationReached(pausedDraft);
            }
          })
          .catch(() => {
            if (startSeq === this.sessionSeq) callbacks.onError('error');
          });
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
    if (this.pauseInFlight) return this.pauseInFlight;
    const seq = this.sessionSeq;
    const run = (async (): Promise<VoiceRecordingDraft | null> => {
      if (this.recorder && this.recorder.state !== 'inactive') {
        const segmentBlob = await this.stopCurrentRecorder();
        if (seq !== this.sessionSeq) return null;
        if (segmentBlob && segmentBlob.size > 0) {
          this.segments.push(segmentBlob);
        }
      }
      if (seq !== this.sessionSeq || this.segments.length === 0) return null;

      const merged = await mergeAudioSegments(this.segments, this.liveLevels);
      // Проверяем поколение ПОСЛЕ декодирования/склейки, до `URL.createObjectURL` и записи `draft` (#1711).
      if (seq !== this.sessionSeq) return null;
      const durationMs = Math.min(
        this.maxDurationMs,
        merged.durationMs ?? Math.max(this.accumulatedMs, 0),
      );
      this.accumulatedMs = durationMs;
      this.revokeDraftUrl();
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
    })();
    this.pauseInFlight = run;
    try {
      return await run;
    } finally {
      if (this.pauseInFlight === run) this.pauseInFlight = null;
    }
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
    // Если `pause()` уже в полёте, дожидаемся его, иначе не ловим `this.draft === null` (#1711).
    const readyDraft = this.pauseInFlight
      ? await this.pauseInFlight
      : this.recorder && this.recorder.state !== 'inactive'
        ? await this.pause()
        : this.draft;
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
    // Инвалидируем незавершённые `start()`/`pause()` и гарантированно резолвим
    // ожидающий `stopCurrentRecorder()`, исключая вечный deadlock `busyRef` (#1711).
    this.sessionSeq += 1;
    this.pauseInFlight = null;
    this.stopTimer();
    this.resolvePendingStop(null);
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

  /** Гарантированно завершает ожидающий промис остановки `MediaRecorder`. */
  private resolvePendingStop(blob: Blob | null): void {
    const resolve = this.stopWaiter;
    this.stopWaiter = null;
    resolve?.(blob);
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
      this.stopWaiter = resolve;
      recorder.onstop = () => {
        const mime = recorder.mimeType || this.mime || 'audio/webm';
        const blob = this.chunks.length > 0 ? new Blob(this.chunks, { type: mime }) : null;
        this.chunks = [];
        this.recorder = null;
        this.cleanupStream();
        this.resolvePendingStop(blob);
      };
      try {
        recorder.stop();
      } catch {
        this.recorder = null;
        this.cleanupStream();
        this.resolvePendingStop(null);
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
