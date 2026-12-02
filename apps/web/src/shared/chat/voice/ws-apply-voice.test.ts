import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { chatKeys } from '../chat-keys.js';
import { applyVoiceListenedEvent, normalizeSentVoiceListened } from './ws-apply-voice.js';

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
