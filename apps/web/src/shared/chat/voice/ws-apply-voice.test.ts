import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { api } from '../../api-client.js';
import { chatKeys } from '../chat-keys.js';
import {
  applyVoiceListenedEvent,
  applyVoiceTranscribedEvent,
  normalizeSentVoiceListened,
  retryVoiceTranscript,
} from './ws-apply-voice.js';

vi.mock('../../api-client.js', () => ({
  api: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn() },
}));

/** Модульные тесты локального применения голосовых WS-событий (#1172). */

function makeVoiceMessage(authorId: string, listened: boolean): ChatMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 5,
    clientMessageId: 'cid-1',
    author: { id: authorId, displayName: 'Сотрудник', avatarUrl: null },
    text: '',
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [
      {
        id: 'att-1',
        fileId: 'file-1',
        name: 'voice.webm',
        size: 2048,
        mime: 'audio/webm',
        kind: 'voice',
        url: '/api/v1/files/file-1/content',
        thumbnailUrl: null,
        previewKind: 'file',
        pdfUrl: null,
        width: null,
        height: null,
        durationMs: 4_000,
        waveform: [10, 50, 80],
        listened,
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
    kind: 'text',
    block: null,
    linkPreview: null,
    createdAt: new Date().toISOString(),
  };
}

describe('ws-apply-voice (#1172)', () => {
  it('normalizeSentVoiceListened выставляет listened=true автору и listened=false получателю', () => {
    const broadcast = makeVoiceMessage('author-1', false);

    const forAuthor = normalizeSentVoiceListened(broadcast, 'author-1');
    expect(forAuthor.attachments[0]?.listened).toBe(true);

    const forRecipient = normalizeSentVoiceListened(broadcast, 'recipient-2');
    expect(forRecipient.attachments[0]?.listened).toBe(false);
  });

  it('applyVoiceListenedEvent гасит точку непрослушанного голосового в кэше беседы', () => {
    const qc = new QueryClient();
    const key = chatKeys.messages('conv-1');
    qc.setQueryData<Paginated<ChatMessage>>(key, {
      items: [makeVoiceMessage('author-1', false)],
      nextCursor: null,
    });

    applyVoiceListenedEvent(qc, { conversationId: 'conv-1', messageId: 'msg-1' });
    const updated = qc.getQueryData<Paginated<ChatMessage>>(key);
    expect(updated?.items[0]?.attachments[0]?.listened).toBe(true);
  });
});

describe('ws-apply-voice: транскрибация (#1241)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('applyVoiceTranscribedEvent патчит вложение в основной ленте и в открытом треде без рефетча', () => {
    const qc = new QueryClient();
    const feedKey = chatKeys.messages('conv-1');
    const threadKey = chatKeys.thread('conv-1', 'root-1');
    qc.setQueryData<Paginated<ChatMessage>>(feedKey, {
      items: [makeVoiceMessage('author-1', false)],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ChatMessage>>(threadKey, {
      items: [makeVoiceMessage('author-1', false)],
      nextCursor: null,
    });

    applyVoiceTranscribedEvent(qc, {
      conversationId: 'conv-1',
      messageId: 'msg-1',
      attachmentId: 'att-1',
      transcriptStatus: 'ready',
      transcriptText: 'Расшифрованный текст',
    });

    const feedAtt = qc.getQueryData<Paginated<ChatMessage>>(feedKey)?.items[0]?.attachments[0];
    const threadAtt = qc.getQueryData<Paginated<ChatMessage>>(threadKey)?.items[0]?.attachments[0];
    expect(feedAtt?.transcriptStatus).toBe('ready');
    expect(feedAtt?.transcriptText).toBe('Расшифрованный текст');
    expect(threadAtt?.transcriptStatus).toBe('ready');
    expect(threadAtt?.transcriptText).toBe('Расшифрованный текст');
  });

  it('retryVoiceTranscript оптимистично ставит pending до ответа и откатывает в failed при ошибке', async () => {
    const qc = new QueryClient();
    const key = chatKeys.messages('conv-1');
    const msg = makeVoiceMessage('author-1', true);
    msg.attachments[0] = {
      ...msg.attachments[0]!,
      transcriptStatus: 'failed',
      transcriptText: null,
    };
    qc.setQueryData<Paginated<ChatMessage>>(key, { items: [msg], nextCursor: null });

    let rejectReq!: (err: Error) => void;
    vi.mocked(api).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectReq = reject;
        }),
    );

    const promise = retryVoiceTranscript(qc, {
      conversationId: 'conv-1',
      messageId: 'msg-1',
      attachmentId: 'att-1',
      previousStatus: 'failed',
      previousText: null,
    });

    // Сразу до ответа сервера статус стал pending.
    expect(
      qc.getQueryData<Paginated<ChatMessage>>(key)?.items[0]?.attachments[0]?.transcriptStatus,
    ).toBe('pending');

    rejectReq(new Error('network down'));
    await promise;

    // После ошибки — откат в failed + toast.
    expect(
      qc.getQueryData<Paginated<ChatMessage>>(key)?.items[0]?.attachments[0]?.transcriptStatus,
    ).toBe('failed');
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
