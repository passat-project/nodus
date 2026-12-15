// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type MessageAttachment } from '@nodus/contracts';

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

/** Тесты связки записи голосового сообщения с отправкой композера (#1172). */

const UPLOADED: MessageAttachment = {
  id: 'att-voice-1',
  fileId: 'file-voice-1',
  name: 'voice.webm',
  size: 4096,
  mime: 'audio/webm',
  kind: 'voice',
  url: '/api/v1/files/f1/content',
  thumbnailUrl: null,
  previewKind: 'file',
  pdfUrl: null,
  width: null,
  height: null,
  durationMs: 4_000,
  waveform: [10, 50],
  listened: true,
};

describe('useComposerVoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrepareFinish.mockResolvedValue({
      file: new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' }),
      durationMs: 4_000,
      waveform: [10, 50],
    });
    mockUploadVoice.mockResolvedValue(UPLOADED);
  });

  afterEach(() => {
    cleanup();
  });

  it('загружает голос с волной и отправляет вместе с подписью и цитатой', async () => {
    const onSubmit = vi.fn();
    const requestScrollEnd = vi.fn();

    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'conv-1',
        draft: {
          ...EMPTY_DRAFT,
          text: '  Подпись к голосовому  ',
          reply: {
            messageId: 'm-reply',
            author: { id: 'u-1', displayName: 'Борис', avatarUrl: null },
            snippet: 'Привет',
            quoteText: null,
            attachmentKind: null,
            stickerUrl: null,
            stickerEmoji: null,
            stickerMime: null,
            inThread: null,
          },
          urgent: true,
        },
        draftMentions: [],
        onSubmit,
        requestScrollEnd,
      }),
    );

    expect(result.current.hasDraft).toBe(true);

    await act(async () => {
      await result.current.sendVoice();
    });

    expect(mockSetUploading).toHaveBeenNthCalledWith(1, true);
    expect(mockUploadVoice).toHaveBeenCalledWith(expect.any(File), {
      durationMs: 4_000,
      waveform: [10, 50],
    });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Подпись к голосовому',
        urgent: true,
        attachments: [expect.objectContaining({ attachment: UPLOADED, status: 'ready' })],
      }),
    );
    expect(requestScrollEnd).toHaveBeenCalledTimes(1);
    expect(mockDiscard).toHaveBeenCalledTimes(1);
  });

  it('ставит uploading до prepareFinish — панель не мигает черновиком при сборке файла', async () => {
    let resolveFinish:
      ((value: { file: File; durationMs: number; waveform: number[] }) => void) | undefined;
    mockPrepareFinish.mockImplementationOnce(
      () =>
        new Promise<{ file: File; durationMs: number; waveform: number[] }>((resolve) => {
          resolveFinish = resolve;
        }),
    );
    const onSubmit = vi.fn();
    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'conv-1',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit,
        requestScrollEnd: vi.fn(),
      }),
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.sendVoice();
    });
    expect(mockSetUploading).toHaveBeenCalledTimes(1);
    expect(mockSetUploading).toHaveBeenCalledWith(true);
    expect(mockUploadVoice).not.toHaveBeenCalled();

    await act(async () => {
      resolveFinish?.({
        file: new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' }),
        durationMs: 4_000,
        waveform: [10, 50],
      });
      await pending;
    });
    expect(mockSetUploading).not.toHaveBeenCalledWith(false);
    expect(mockUploadVoice).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('повторный вызов отправки во время сборки файла игнорируется', async () => {
    let resolveFinish:
      ((value: { file: File; durationMs: number; waveform: number[] }) => void) | undefined;
    mockPrepareFinish.mockImplementationOnce(
      () =>
        new Promise<{ file: File; durationMs: number; waveform: number[] }>((resolve) => {
          resolveFinish = resolve;
        }),
    );
    const onSubmit = vi.fn();
    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'conv-1',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit,
        requestScrollEnd: vi.fn(),
      }),
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.sendVoice();
      void result.current.sendVoice();
    });
    expect(mockPrepareFinish).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFinish?.({
        file: new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' }),
        durationMs: 4_000,
        waveform: [10, 50],
      });
      await pending;
    });
    expect(mockUploadVoice).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('при ошибке загрузки показывает тост и сохраняет черновик для повтора', async () => {
    mockUploadVoice.mockRejectedValueOnce(new Error('network'));
    const onSubmit = vi.fn();

    const { result } = renderHook(() =>
      useComposerVoice({
        focusId: 'conv-1',
        draft: EMPTY_DRAFT,
        draftMentions: [],
        onSubmit,
        requestScrollEnd: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.sendVoice();
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(ui.chat.uploadFailed);
    expect(mockSetUploading).toHaveBeenLastCalledWith(false);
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

    expect(voiceTranscribe).toHaveBeenCalledWith(expect.any(File), 4_000);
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
});
