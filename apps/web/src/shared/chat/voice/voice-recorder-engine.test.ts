// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { classifyMicError, VoiceRecorderEngine } from './voice-recorder-engine.js';

/** Модульные тесты `VoiceRecorderEngine` (#1711): защита от зависания `stop()` и утечек `blob:` URL. */
describe('VoiceRecorderEngine (#1711)', () => {
  let lastRecorder: {
    state: string;
    ondataavailable: ((e: { data: Blob }) => void) | null;
    onstop: (() => void) | null;
    onerror: (() => void) | null;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  } | null = null;
  const origMediaDevices = navigator.mediaDevices;
  const origMediaRecorder = globalThis.MediaRecorder;
  const createUrlSpy = vi.fn(() => 'blob:voice-test');
  const revokeUrlSpy = vi.fn();

  beforeEach(() => {
    lastRecorder = null;
    createUrlSpy.mockClear();
    revokeUrlSpy.mockClear();
    URL.createObjectURL = createUrlSpy;
    URL.revokeObjectURL = revokeUrlSpy;

    const track = { stop: vi.fn() };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })),
      },
    });

    const recordInstance = (instance: FakeMediaRecorder) => {
      lastRecorder = instance;
    };
    class FakeMediaRecorder {
      static isTypeSupported = vi.fn(() => true);
      state = 'inactive';
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start = vi.fn(() => {
        this.state = 'recording';
      });
      stop = vi.fn(() => {
        this.state = 'inactive';
      });
      constructor() {
        recordInstance(this);
      }
    }
    globalThis.MediaRecorder = FakeMediaRecorder as unknown as typeof MediaRecorder;
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: origMediaDevices,
    });
    globalThis.MediaRecorder = origMediaRecorder;
  });

  it('discard() во время ожидания stop() немедленно завершает промис pause() без утечки blob URL', async () => {
    const engine = new VoiceRecorderEngine();
    await engine.start({
      onTick: vi.fn(),
      onMaxDurationReached: vi.fn(),
      onError: vi.fn(),
    });

    // stop() не вызывает onstop (имитируем подвисший браузерный MediaRecorder).
    const pausePromise = engine.pause();
    engine.discard();

    await expect(pausePromise).resolves.toBeNull();
    expect(createUrlSpy).not.toHaveBeenCalled();
  });

  it('onerror на MediaRecorder во время stop() завершает ожидание без deadlock', async () => {
    const engine = new VoiceRecorderEngine();
    await engine.start({
      onTick: vi.fn(),
      onMaxDurationReached: vi.fn(),
      onError: vi.fn(),
    });

    const pausePromise = engine.pause();
    lastRecorder?.onerror?.();

    await expect(pausePromise).resolves.toBeNull();
    expect(createUrlSpy).not.toHaveBeenCalled();
  });

  it('classifyMicError классифицирует ошибки разрешений, отсутствия микрофона и прочие ошибки', () => {
    expect(classifyMicError(new DOMException('denied', 'NotAllowedError'))).toBe('denied');
    expect(classifyMicError(new DOMException('missing', 'NotFoundError'))).toBe('not-found');
    expect(classifyMicError(new Error('other'))).toBe('error');
  });
});
