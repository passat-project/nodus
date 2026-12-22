// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { VoiceMessageBubble } from './voice-message-bubble.js';
import { useVoicePlayerStore } from './voice-player-store.js';

/**
 * Значок паузы на голосовых — `PauseGlyph` с целочисленной геометрией
 * (#1558 п.7, репро Воронич): lucide `Pause` на дробном масштабе
 * (`--ui-scale: 1.25`, size-4 = 20px) рисует палочки разной видимой толщины
 * из-за антиалиасинга дробных координат. Проверяем по viewBox: `0 0 16 16`
 * — PauseGlyph, у lucide — `0 0 24 24`. Мини-плеер и полоса записи покрыты
 * в voice-mini-player.test.tsx и voice-composer-bar.test.tsx.
 */

const MESSAGE: ChatMessage = {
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

afterEach(() => {
  cleanup();
  useVoicePlayerStore.setState({ active: null, playing: false, loading: false });
});

describe('Значок паузы голосовых — PauseGlyph (#1558 п.7)', () => {
  it('в пузыре голосового при воспроизведении — целочисленный PauseGlyph, не lucide', () => {
    useVoicePlayerStore.setState({
      active: {
        messageId: MESSAGE.id,
        attachmentId: MESSAGE.attachments[0]!.id,
        conversationId: MESSAGE.conversationId,
        threadRootId: null,
        authorName: 'Иван Петров',
        url: '/api/v1/files/f1/content',
        durationMs: 24_000,
        waveform: [15, 45, 90, 60, 25],
      },
      playing: true,
      loading: false,
    });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <VoiceMessageBubble message={MESSAGE} attachment={MESSAGE.attachments[0]!} mine={false} />
      </QueryClientProvider>,
    );

    const pause = screen.getByRole('button', { name: 'Пауза' });
    expect(pause.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16');
  });
});
