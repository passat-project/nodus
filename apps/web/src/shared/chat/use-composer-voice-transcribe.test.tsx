// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const { mockUploadVoice, mockPrepareFinish, mockDiscard, mockSetUploading, mockToast } = vi.hoisted(
  () => ({
    mockUploadVoice: vi.fn(),
    mockPrepareFinish: vi.fn(),
    mockDiscard: vi.fn(),
    mockSetUploading: vi.fn(),
    mockToast: { error: vi.fn(), info: vi.fn() },
  }),
);

vi.mock('sonner', () => ({ toast: mockToast }));
vi.mock('./upload-attachment.js', () => ({
  uploadVoiceAttachment: mockUploadVoice,
}));
vi.mock('./voice/use-voice-recorder.js', () => ({
  useVoiceRecorder: vi.fn(() => ({
    mode: 'paused',
    durationMs: 4_000,
    liveLevels: [],
    draft: {
      blob: new Blob([new Uint8Array([1])], { type: 'audio/webm' }),
      objectUrl: 'blob:draft',
      mime: 'audio/webm',
      ext: 'webm',
      durationMs: 4_000,
      waveform: [10, 50],
    },
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    discard: mockDiscard,
    prepareFinish: mockPrepareFinish,
    finish: vi.fn(),
    setUploading: mockSetUploading,
  })),
}));

import { EMPTY_DRAFT } from './chat-drafts.js';
import { useComposerVoice } from './use-composer-voice.js';

/** Тесты режима распознавания голоса ассистента (#1300). */

describe('useComposerVoice — распознавание', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrepareFinish.mockResolvedValue({
      file: new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' }),
      durationMs: 4_000,
      waveform: [10, 50],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('в режиме распознавания отдаёт аудио в STT и вставляет текст без отправки', async () => {
    const voiceTranscribe = vi.fn(async () => '  Поставь задачу на завтра  ');
    const onTranscribed = vi.fn();
    const onSubmit = vi.fn();

    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'assistant',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit,
        requestScrollEnd: vi.fn(),
        voiceTranscribe,
        onTranscribed,
      }),
    );

    expect(result.current.voiceAction).toBe('transcribe');
    await act(async () => {
      await result.current.sendVoice();
    });

    expect(voiceTranscribe).toHaveBeenCalledWith(expect.any(File), 4_000, expect.any(AbortSignal));
    expect(onTranscribed).toHaveBeenCalledWith('Поставь задачу на завтра');
    expect(mockDiscard).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('пустое распознавание оставляет черновик для повтора и не вставляет текст', async () => {
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'assistant',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit: vi.fn(),
        requestScrollEnd: vi.fn(),
        voiceTranscribe: vi.fn(async () => '   '),
        onTranscribed,
      }),
    );

    await act(async () => {
      await result.current.sendVoice();
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
    expect(mockSetUploading).toHaveBeenLastCalledWith(false);
  });

  it('сбой распознавания показывает тост и сохраняет аудио-черновик', async () => {
    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'assistant',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit: vi.fn(),
        requestScrollEnd: vi.fn(),
        voiceTranscribe: vi.fn(async () => {
          throw new Error('stt failed');
        }),
        onTranscribed: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.sendVoice();
    });

    expect(mockToast.error).toHaveBeenCalledWith(ui.chat.voiceTranscribeError);
    expect(mockDiscard).not.toHaveBeenCalled();
    expect(mockSetUploading).toHaveBeenLastCalledWith(false);
  });

  it('двойной вызов распознавания не дублирует текст и не запускает второй POST', async () => {
    const finished = {
      file: new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' }),
      durationMs: 4_000,
      waveform: [10, 50],
    };
    let resolvePrepare!: (value: typeof finished) => void;
    mockPrepareFinish.mockReturnValueOnce(
      new Promise<typeof finished>((resolve) => {
        resolvePrepare = resolve;
      }),
    );
    const voiceTranscribe = vi.fn(async () => 'Текст');
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'assistant',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit: vi.fn(),
        requestScrollEnd: vi.fn(),
        voiceTranscribe,
        onTranscribed,
      }),
    );

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.sendVoice();
      second = result.current.sendVoice();
    });
    await act(async () => {
      resolvePrepare(finished);
      await Promise.all([first, second]);
    });

    expect(voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(onTranscribed).toHaveBeenCalledTimes(1);
    expect(mockSetUploading).toHaveBeenCalledTimes(1);
  });

  it('размонтирование во время распознавания отменяет запрос и не пишет в черновик', async () => {
    let resolveTranscribe: ((value: string) => void) | undefined;
    let receivedSignal: AbortSignal | undefined;
    const voiceTranscribe = vi.fn(
      (_file: File, _durationMs: number, signal?: AbortSignal) =>
        new Promise<string>((resolve) => {
          receivedSignal = signal;
          resolveTranscribe = resolve;
        }),
    );
    const onTranscribed = vi.fn();
    const { result, unmount } = renderHook(() =>
      useComposerVoice({
        focusId: 'assistant',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit: vi.fn(),
        requestScrollEnd: vi.fn(),
        voiceTranscribe,
        onTranscribed,
      }),
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.sendVoice();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(receivedSignal?.aborted).toBe(false);

    unmount();
    expect(receivedSignal?.aborted).toBe(true);
    await act(async () => {
      resolveTranscribe?.('Устаревший текст');
      await pending;
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it('смена focusId отменяет устаревшее распознавание и не пишет в новый черновик', async () => {
    let resolveTranscribe: ((value: string) => void) | undefined;
    let receivedSignal: AbortSignal | undefined;
    const voiceTranscribe = vi.fn(
      (_file: File, _durationMs: number, signal?: AbortSignal) =>
        new Promise<string>((resolve) => {
          receivedSignal = signal;
          resolveTranscribe = resolve;
        }),
    );
    const onTranscribed = vi.fn();
    const { result, rerender } = renderHook(
      ({ focusId }: { focusId: string }) =>
        useComposerVoice({
          focusId,
          draft: EMPTY_DRAFT,
          draftMentions: [],
          onSubmit: vi.fn(),
          requestScrollEnd: vi.fn(),
          voiceTranscribe,
          onTranscribed,
        }),
      { initialProps: { focusId: 'assistant' } },
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.sendVoice();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(receivedSignal?.aborted).toBe(false);

    rerender({ focusId: 'another-session' });
    expect(receivedSignal?.aborted).toBe(true);
    await act(async () => {
      resolveTranscribe?.('Устаревший текст');
      await pending;
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
  });
});
