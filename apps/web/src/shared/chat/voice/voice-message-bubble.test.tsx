// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, VoiceTranscriptStatus } from '@nodus/contracts';

import { api } from '../../api-client.js';
import { chatKeys } from '../chat-keys.js';
import { VoiceMessageBubble } from './voice-message-bubble.js';
import { useVoicePlayerStore } from './voice-player-store.js';

vi.mock('../../api-client.js', () => ({
  api: vi.fn(() => Promise.resolve({ messageId: 'm-1', listened: true })),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const VOICE_MESSAGE: ChatMessage = {
  id: '00000000-0000-4000-8000-000000000011',
  conversationId: '00000000-0000-4000-8000-000000000001',
  seq: 1,
  clientMessageId: 'c-1',
  author: {
    id: '00000000-0000-4000-8000-000000000099',
    displayName: 'Иван Петров',
    avatarUrl: null,
  },
  text: '',
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [
    {
      id: '00000000-0000-4000-8000-000000000055',
      fileId: '00000000-0000-4000-8000-000000000066',
      name: 'voice.webm',
      size: 12_000,
      mime: 'audio/webm',
      kind: 'voice',
      url: '/api/v1/files/f1/content',
      thumbnailUrl: null,
      previewKind: 'video',
      pdfUrl: null,
      width: null,
      height: null,
      durationMs: 24_000,
      waveform: [15, 45, 90, 60, 25],
      listened: false,
      transcriptStatus: 'none',
      transcriptText: null,
    },
  ],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('VoiceMessageBubble (#1172)', () => {
  afterEach(() => {
    cleanup();
  });
  it('отображает длительность, точку «не прослушано» и плотную волну-слайдер без пилюли скорости', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.messages(VOICE_MESSAGE.conversationId), {
      items: [VOICE_MESSAGE],
      nextCursor: null,
    });
    useVoicePlayerStore.setState({ active: null, playing: false, playbackRate: 1, positions: {} });

    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble
          message={VOICE_MESSAGE}
          attachment={VOICE_MESSAGE.attachments[0]!}
          mine={false}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText('0:24')).toBeTruthy();
    expect(screen.getByLabelText('Не прослушано')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Позиция воспроизведения' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Скорость воспроизведения/ })).toBeNull();
  });

  it('оптимистично гасит точку «не прослушано» и вызывает POST .../listened при старте', async () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.messages(VOICE_MESSAGE.conversationId), {
      items: [VOICE_MESSAGE],
      nextCursor: null,
    });
    const toggleSpy = vi
      .spyOn(useVoicePlayerStore.getState(), 'toggle')
      .mockImplementation((track, _queue, onStart) => {
        onStart?.(track);
      });

    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble
          message={VOICE_MESSAGE}
          attachment={VOICE_MESSAGE.attachments[0]!}
          mine={false}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Воспроизвести голосовое' }));
    expect(api).toHaveBeenCalledWith(
      `/chat/conversations/${VOICE_MESSAGE.conversationId}/messages/${VOICE_MESSAGE.id}/listened`,
      { method: 'POST', body: {} },
    );
    const updated = qc.getQueryData<{ items: ChatMessage[] }>(
      chatKeys.messages(VOICE_MESSAGE.conversationId),
    );
    expect(updated?.items[0]?.attachments[0]?.listened).toBe(true);
    toggleSpy.mockRestore();
  });
});

/** Хелпер сборки тестового голосового сообщения с нужным статусом транскрибации (#1241). */
function withTranscript(status: VoiceTranscriptStatus, text: string | null): ChatMessage {
  return {
    ...VOICE_MESSAGE,
    attachments: [
      {
        ...VOICE_MESSAGE.attachments[0]!,
        transcriptStatus: status,
        transcriptText: text,
      },
    ],
  };
}

describe('VoiceMessageBubble: транскрибация (#1241)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('при transcriptStatus=none не показывает кнопок и статусов расшифровки', () => {
    const qc = new QueryClient();
    const msg = withTranscript('none', null);
    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Показать текст' })).toBeNull();
    expect(screen.queryByText('Расшифровывается…')).toBeNull();
    expect(screen.queryByText('Повторить расшифровку')).toBeNull();
  });

  it('при transcriptStatus=pending показывает индикатор и подпись «Расшифровывается…»', () => {
    const qc = new QueryClient();
    const msg = withTranscript('pending', null);
    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole('status', { name: 'Расшифровывается…' })).toBeTruthy();
    expect(screen.getByText('Расшифровывается…')).toBeTruthy();
  });

  it('при ready держит расшифровку свёрнутой, раскрывает по кнопке и копирует текст', async () => {
    const qc = new QueryClient();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const text = 'Проверили давление в системе ВК, всё по норме.';
    const msg = withTranscript('ready', text);

    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={true} />
      </QueryClientProvider>,
    );

    const toggle = screen.getByRole('button', { name: 'Показать текст' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Пока блок свёрнут — скрыт от дерева доступности (`aria-hidden="true"`).
    expect(screen.queryByRole('region', { name: 'Расшифровка голосового сообщения' })).toBeNull();

    fireEvent.click(toggle);
    expect(
      screen.getByRole('button', { name: 'Свернуть текст' }).getAttribute('aria-expanded'),
    ).toBe('true');
    const region = screen.getByRole('region', { name: 'Расшифровка голосового сообщения' });
    expect(region).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(text);
      expect(screen.getByRole('button', { name: 'Скопировано' })).toBeTruthy();
    });
  });

  it('использует fallback execCommand при недоступном navigator.clipboard', async () => {
    const qc = new QueryClient();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    const execSpy = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', { value: execSpy, configurable: true });
    const msg = withTranscript('ready', 'Резервное копирование');

    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Показать текст' }));
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith('copy');
      expect(screen.getByRole('button', { name: 'Скопировано' })).toBeTruthy();
    });
  });

  it('динамически подстраивает высоту без скролла на коротких сообщениях и включает скролл только выше порога', () => {
    const qc = new QueryClient();
    const shortMsg = withTranscript('ready', 'Короткая расшифровка на пару строк.');

    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={shortMsg} attachment={shortMsg.attachments[0]!} mine={true} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Показать текст' }));
    const shortContainer = screen.getByText('Короткая расшифровка на пару строк.').parentElement;
    expect(shortContainer?.dataset.scrollable).toBe('false');
    expect(shortContainer?.style.overflowY).toBe('');
    unmount();

    // Симулируем длинный текст, натуральная высота которого превышает порог 356px.
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(640);
    const longMsg = withTranscript('ready', 'Длинный текст разбора совещания по проекту.');
    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={longMsg} attachment={longMsg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Показать текст' }));
    const longContainer = screen.getByText(
      'Длинный текст разбора совещания по проекту.',
    ).parentElement;
    expect(longContainer?.dataset.scrollable).toBe('true');
    expect(longContainer?.style.overflowY).toBe('auto');
    spy.mockRestore();
  });

  it('при ready с пустым текстом показывает «Речь не распознана» без кнопки раскрытия', () => {
    const qc = new QueryClient();
    const msg = withTranscript('ready', '');
    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Показать текст' })).toBeNull();
    expect(screen.getByText('Речь не распознана')).toBeTruthy();
  });

  it('при failed оптимистично переводит в pending до ответа сервера и вызывает POST .../transcribe', async () => {
    const qc = new QueryClient();
    const msg = withTranscript('failed', null);
    qc.setQueryData(chatKeys.messages(msg.conversationId), {
      items: [msg],
      nextCursor: null,
    });

    let resolveReq!: (v: unknown) => void;
    vi.mocked(api).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReq = resolve;
        }),
    );

    render(
      <QueryClientProvider client={qc}>
        <VoiceMessageBubble message={msg} attachment={msg.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText('Повторить расшифровку'));

    // До ответа сервера кэш уже оптимистично переведён в pending (I4).
    const optimistic = qc.getQueryData<{ items: ChatMessage[] }>(
      chatKeys.messages(msg.conversationId),
    );
    expect(optimistic?.items[0]?.attachments[0]?.transcriptStatus).toBe('pending');
    expect(api).toHaveBeenCalledWith(
      `/chat/conversations/${msg.conversationId}/messages/${msg.id}/attachments/${msg.attachments[0]!.id}/transcribe`,
      { method: 'POST', body: {} },
    );

    resolveReq({
      attachmentId: msg.attachments[0]!.id,
      transcriptStatus: 'ready',
      transcriptText: 'Готово после повтора',
    });

    await waitFor(() => {
      const settled = qc.getQueryData<{ items: ChatMessage[] }>(
        chatKeys.messages(msg.conversationId),
      );
      expect(settled?.items[0]?.attachments[0]?.transcriptStatus).toBe('ready');
      expect(settled?.items[0]?.attachments[0]?.transcriptText).toBe('Готово после повтора');
    });
  });
});
