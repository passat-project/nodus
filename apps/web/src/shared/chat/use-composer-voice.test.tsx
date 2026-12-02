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
    mockToast: { error: vi.fn() },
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
});
