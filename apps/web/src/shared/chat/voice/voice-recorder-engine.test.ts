// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { classifyMicError, VoiceRecorderEngine } from './voice-recorder-engine.js';

describe('VoiceRecorderEngine (#1172, #1711)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('классифицирует ошибки доступа и отсутствия микрофона', () => {
    expect(classifyMicError(new DOMException('denied', 'NotAllowedError'))).toBe('denied');
    expect(classifyMicError(new DOMException('missing', 'NotFoundError'))).toBe('not-found');
    expect(classifyMicError(new Error('other'))).toBe('error');
  });

  it('выбрасывает unsupported, если MediaRecorder недоступен', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    const engine = new VoiceRecorderEngine();
    await expect(
      engine.start({
        onTick: vi.fn(),
        onMaxDurationReached: vi.fn(),
        onError: vi.fn(),
      }),
    ).rejects.toThrow('unsupported');
  });

  it('пишет сегмент, освобождает микрофон на паузе и возвращает файл при finish', async () => {
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => fakeStream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-voice'),
      revokeObjectURL: vi.fn(),
    });

    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm;codecs=opus';
      ondataavailable: ((e: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob([new Uint8Array(64)], { type: 'audio/webm' }),
        } as BlobEvent);
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);

    const engine = new VoiceRecorderEngine();
    await engine.start({
      onTick: vi.fn(),
      onMaxDurationReached: vi.fn(),
      onError: vi.fn(),
    });
    now = 3500;
    const draft = await engine.pause();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(draft).not.toBeNull();
    expect(draft?.durationMs).toBe(2500);

    const finished = await engine.finish();
    expect(finished.durationMs).toBe(2500);
    expect(finished.file.name).toMatch(/^voice-.*\.webm$/);
    expect(finished.waveform.length).toBeGreaterThan(0);

    perfSpy.mockRestore();
  });

  it('отклоняет слишком короткую запись (< 1 с) с кодом too-short', async () => {
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => fakeStream) } });
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:short'), revokeObjectURL: vi.fn() });

    class ShortRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((e: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob([new Uint8Array(8)], { type: 'audio/webm' }),
        } as BlobEvent);
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', ShortRecorder);

    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const engine = new VoiceRecorderEngine();
    await engine.start({ onTick: vi.fn(), onMaxDurationReached: vi.fn(), onError: vi.fn() });
    now = 1400;
    await expect(engine.finish()).rejects.toThrow('too-short');
    perfSpy.mockRestore();
  });

  it('discard() во время ожидания getUserMedia немедленно останавливает треки и не запускает запись (PERF-08)', async () => {
    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    let resolveMedia!: (stream: MediaStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveMedia = resolve;
        }),
    );
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const recorderStart = vi.fn();
    class SpyRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      start = recorderStart;
    }
    vi.stubGlobal('MediaRecorder', SpyRecorder);

    const engine = new VoiceRecorderEngine();
    const startPromise = engine.start({
      onTick: vi.fn(),
      onMaxDurationReached: vi.fn(),
      onError: vi.fn(),
    });
    engine.discard();
    resolveMedia(fakeStream);
    await startPromise;

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(recorderStart).not.toHaveBeenCalled();
  });

  it('discard() и onerror во время ожидания stop() немедленно завершают pause() без утечки blob URL (#1711)', async () => {
    const createUrlSpy = vi.fn(() => 'blob:voice-test');
    vi.stubGlobal('URL', { createObjectURL: createUrlSpy, revokeObjectURL: vi.fn() });
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => fakeStream) } });

    let lastRec: { onerror: (() => void) | null } | null = null;
    const captureRec = (rec: { onerror: (() => void) | null }) => {
      lastRec = rec;
    };
    class StuckRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((e: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        captureRec(this);
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
      }
    }
    vi.stubGlobal('MediaRecorder', StuckRecorder);

    const engine1 = new VoiceRecorderEngine();
    await engine1.start({ onTick: vi.fn(), onMaxDurationReached: vi.fn(), onError: vi.fn() });
    const p1 = engine1.pause();
    engine1.discard();
    await expect(p1).resolves.toBeNull();

    const engine2 = new VoiceRecorderEngine();
    await engine2.start({ onTick: vi.fn(), onMaxDurationReached: vi.fn(), onError: vi.fn() });
    const p2 = engine2.pause();
    lastRec!.onerror?.();
    await expect(p2).resolves.toBeNull();
    expect(createUrlSpy).not.toHaveBeenCalled();
  });

  it('prepareFinished() во время выполняющегося pause() дожидается pauseInFlight и не бросает ложный too-short (#1711)', async () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:ready'), revokeObjectURL: vi.fn() });
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => fakeStream) } });

    let triggerStop!: () => void;
    class DeferredStopRecorder {
      static isTypeSupported = () => true;
      state: RecordingState = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: ((e: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        triggerStop = () => {
          this.ondataavailable?.({
            data: new Blob([new Uint8Array(64)], { type: 'audio/webm' }),
          } as BlobEvent);
          this.onstop?.();
        };
      }
    }
    vi.stubGlobal('MediaRecorder', DeferredStopRecorder);

    let now = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const engine = new VoiceRecorderEngine();
    await engine.start({ onTick: vi.fn(), onMaxDurationReached: vi.fn(), onError: vi.fn() });
    now = 3500;

    // pause() перевёл recorder.state в 'inactive', но ещё ждёт асинхронный onstop.
    const pausePromise = engine.pause();
    const finishPromise = engine.prepareFinished();
    triggerStop();

    const [draft, prepared] = await Promise.all([pausePromise, finishPromise]);
    expect(draft).not.toBeNull();
    expect(prepared.recording.durationMs).toBe(2500);
    engine.discard();
    perfSpy.mockRestore();
  });
});
