// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { api } from '../../api-client.js';
import { chatKeys } from '../chat-keys.js';
import { VoiceMessageBubble } from './voice-message-bubble.js';
import { useVoicePlayerStore } from './voice-player-store.js';

vi.mock('../../api-client.js', () => ({
  api: vi.fn(() => Promise.resolve({ messageId: 'm-1', listened: true })),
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
  it('отображает длительность, точку «не прослушано», волну-слайдер и переключатель скорости', () => {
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

    const speedBtn = screen.getByRole('button', { name: /Скорость воспроизведения/ });
    expect(speedBtn.textContent).toBe('1×');
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).toBe('1.5×');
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
