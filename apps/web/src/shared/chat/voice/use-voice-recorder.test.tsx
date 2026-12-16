// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const { mockToast, mockEngine } = vi.hoisted(() => ({
  mockToast: {
    error: vi.fn(),
    info: vi.fn(),
  },
  mockEngine: {
    start: vi.fn(),
    pause: vi.fn(),
    prepareFinished: vi.fn(),
    finish: vi.fn(),
    discard: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: mockToast }));
vi.mock('./voice-recorder-engine.js', () => ({
  VoiceRecorderEngine: vi.fn(function () {
    return mockEngine;
  }),
}));

import { useVoicePlayerStore } from './voice-player-store.js';
import { useVoiceRecorder } from './use-voice-recorder.js';
import type { RecorderCallbacks, VoiceRecordingDraft } from './voice-recorder-engine.js';

/** Модульные тесты хука записи голосовых `useVoiceRecorder` (#1172). */

function makeDraft(durationMs = 3_400): VoiceRecordingDraft {
  return {
    blob: new Blob([new Uint8Array([1, 2])], { type: 'audio/webm' }),
    objectUrl: 'blob:voice-draft',
    mime: 'audio/webm',
    ext: 'webm',
    durationMs,
    waveform: [15, 60, 40],
  };
}

describe('useVoiceRecorder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEngine.start.mockResolvedValue(undefined);
    mockEngine.pause.mockResolvedValue(makeDraft());
    const finishedRecording = {
      file: new File([new Uint8Array([1, 2])], 'voice.webm', { type: 'audio/webm' }),
      durationMs: 3_400,
      waveform: [15, 60, 40],
    };
    mockEngine.prepareFinished.mockResolvedValue({
      recording: finishedRecording,
      draft: makeDraft(),
    });
    mockEngine.finish.mockResolvedValue(finishedRecording);
  });

  afterEach(() => {
    cleanup();
  });

  it('start ставит плеер на паузу, обновляет тики/волну, pause отдаёт черновик, resume продолжает, finish завершает', async () => {
    const pausePlayerSpy = vi.spyOn(useVoicePlayerStore.getState(), 'pause');
    let capturedCallbacks: RecorderCallbacks | undefined;
    mockEngine.start.mockImplementation(async (cbs: RecorderCallbacks) => {
      capturedCallbacks = cbs;
    });

    const { result, unmount } = renderHook(() => useVoiceRecorder('conv-1'));

    await act(async () => {
      await result.current.start();
    });
    expect(pausePlayerSpy).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBe('recording');

    // Прогоняем > 180 тиков, чтобы проверить обрезку хвоста живой волны до LIVE_BARS_LIMIT.
    act(() => {
      for (let i = 0; i < 185; i += 1) {
        capturedCallbacks?.onTick(i * 100, (i % 10) * 10);
      }
    });
    expect(result.current.liveLevels).toHaveLength(180);
    expect(result.current.durationMs).toBe(18_400);

    await act(async () => {
      await result.current.pause();
    });
    expect(result.current.mode).toBe('paused');
    expect(result.current.draft?.durationMs).toBe(3_400);

    await act(async () => {
      await result.current.resume();
    });
    expect(result.current.mode).toBe('recording');

    // Достижение лимита длительности переводит запись на паузу и показывает уведомление.
    act(() => {
      capturedCallbacks?.onMaxDurationReached(makeDraft(600_000));
    });
    expect(result.current.mode).toBe('paused');
    expect(mockToast.info).toHaveBeenCalledWith(ui.chat.voiceMaxDuration);

    act(() => {
      result.current.setUploading(true);
    });
    expect(result.current.mode).toBe('uploading');
    act(() => {
      result.current.setUploading(false);
    });
    expect(result.current.mode).toBe('paused');

    const finished = await act(async () => result.current.finish());
    expect(finished?.durationMs).toBe(3_400);
    expect(result.current.mode).toBe('idle');
    expect(result.current.draft).toBeNull();

    unmount();
    expect(mockEngine.discard).toHaveBeenCalled();
  });

  it('prepareFinish во время отправки сохраняет режим uploading и не мигает паузой', async () => {
    let resolveFinished:
      | ((value: {
          recording: { file: File; durationMs: number; waveform: number[] };
          draft: VoiceRecordingDraft;
        }) => void)
      | undefined;
    mockEngine.prepareFinished.mockImplementationOnce(
      () =>
        new Promise<{
          recording: { file: File; durationMs: number; waveform: number[] };
          draft: VoiceRecordingDraft;
        }>((resolve) => {
          resolveFinished = resolve;
        }),
    );
    const { result } = renderHook(() => useVoiceRecorder('conv-upload'));

    await act(async () => {
      await result.current.start();
    });
    act(() => {
      result.current.setUploading(true);
    });
    expect(result.current.mode).toBe('uploading');

    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.prepareFinish();
    });
    await act(async () => {
      resolveFinished?.({
        recording: {
          file: new File([new Uint8Array([1, 2])], 'voice.webm', { type: 'audio/webm' }),
          durationMs: 3_400,
          waveform: [15, 60, 40],
        },
        draft: makeDraft(),
      });
      await pending;
    });

    expect(result.current.mode).toBe('uploading');
    expect(result.current.draft?.durationMs).toBe(3_400);
    act(() => {
      result.current.setUploading(false);
    });
    expect(result.current.mode).toBe('paused');
  });

  it('передаёт потолок записи и своё уведомление для режима распознавания', async () => {
    let capturedCallbacks: RecorderCallbacks | undefined;
    mockEngine.start.mockImplementationOnce(async (cbs: RecorderCallbacks) => {
      capturedCallbacks = cbs;
    });
    const { result } = renderHook(() => useVoiceRecorder('conv-limit', 5_000, 'Лимит 5 минут'));
    await act(async () => {
      await result.current.start();
    });
    expect(capturedCallbacks?.maxDurationMs).toBe(5_000);
    act(() => {
      capturedCallbacks?.onMaxDurationReached(makeDraft(5_000));
    });
    expect(mockToast.info).toHaveBeenCalledWith('Лимит 5 минут');
    expect(result.current.mode).toBe('paused');
  });

  it('discard во время prepareFinish не воскрешает черновик', async () => {
    let resolvePrepare:
      | ((value: {
          recording: { file: File; durationMs: number; waveform: number[] };
          draft: VoiceRecordingDraft;
        }) => void)
      | undefined;
    mockEngine.prepareFinished.mockImplementationOnce(
      () =>
        new Promise<{
          recording: { file: File; durationMs: number; waveform: number[] };
          draft: VoiceRecordingDraft;
        }>((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const { result } = renderHook(() => useVoiceRecorder('conv-discard'));
    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.prepareFinish();
    });
    act(() => {
      result.current.discard();
    });
    await act(async () => {
      resolvePrepare?.({
        recording: {
          file: new File([new Uint8Array([1, 2])], 'voice.webm', { type: 'audio/webm' }),
          durationMs: 3_400,
          waveform: [15, 60, 40],
        },
        draft: makeDraft(),
      });
      expect(await pending).toBeNull();
    });
    expect(result.current.draft).toBeNull();
  });

  it('сбрасывает состояние и черновик при смене resetKey без размонтирования', async () => {
    const { result, rerender } = renderHook(({ key }) => useVoiceRecorder(key), {
      initialProps: { key: 'conv-a' },
    });
    await act(async () => {
      await result.current.start();
      await result.current.pause();
    });
    expect(result.current.mode).toBe('paused');
    expect(result.current.draft).not.toBeNull();

    rerender({ key: 'conv-b' });
    expect(result.current.mode).toBe('idle');
    expect(result.current.draft).toBeNull();
    expect(result.current.durationMs).toBe(0);
  });

  it('отмена во время getUserMedia не включает запись после позднего старта', async () => {
    let resolveStart: (() => void) | undefined;
    mockEngine.start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStart = resolve;
        }),
    );
    const { result } = renderHook(() => useVoiceRecorder('conv-race'));
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.start();
    });
    act(() => {
      result.current.discard();
    });
    await act(async () => {
      resolveStart?.();
      expect(await pending).toBe(false);
    });
    expect(result.current.mode).toBe('idle');
    expect(result.current.draft).toBeNull();
  });

  it('pause с пустым результатом сбрасывает черновик; ошибки микрофона показывают профильные тосты', async () => {
    const { result } = renderHook(() => useVoiceRecorder('conv-2'));

    // Ошибки старта для каждого кода
    const cases: Array<[string, 'error' | 'info', string]> = [
      ['denied', 'error', ui.chat.voiceMicDenied],
      ['not-found', 'error', ui.chat.voiceMicNotFound],
      ['unsupported', 'error', ui.chat.voiceMicUnsupported],
      ['error', 'error', ui.chat.voiceMicError],
    ];
    for (const [code, kind, message] of cases) {
      mockEngine.start.mockRejectedValueOnce(new Error(code));
      await act(async () => {
        await result.current.start();
      });
      expect(mockToast[kind]).toHaveBeenCalledWith(message);
      expect(result.current.mode).toBe('idle');
    }

    // Ошибка во время активной записи (onError)
    let capturedCallbacks: RecorderCallbacks | undefined;
    mockEngine.start.mockImplementationOnce(async (cbs: RecorderCallbacks) => {
      capturedCallbacks = cbs;
    });
    await act(async () => {
      await result.current.start();
    });
    act(() => {
      capturedCallbacks?.onError('error');
    });
    expect(result.current.mode).toBe('idle');

    // pause вернул null → сброс
    mockEngine.pause.mockResolvedValueOnce(null);
    await act(async () => {
      await result.current.pause();
    });
    expect(result.current.mode).toBe('idle');

    // finish с too-short → info-тост и сброс
    mockEngine.prepareFinished.mockReset();
    mockEngine.prepareFinished.mockRejectedValueOnce(new Error('too-short'));
    const res = await act(async () => result.current.finish());
    expect(res).toBeNull();
    expect(mockToast.info).toHaveBeenCalledWith(ui.chat.voiceTooShort);
  });
});
