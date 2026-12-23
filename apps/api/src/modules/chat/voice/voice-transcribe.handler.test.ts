import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import { VoiceTranscribeOnSentHandler } from './voice-transcribe.handler.js';

/** Модульные тесты обработчика `chat.message_sent` для постановки STT в очередь (#1241). */
describe('VoiceTranscribeOnSentHandler (#1241)', () => {
  it('ставит в очередь только голосовые вложения в статусе pending', async () => {
    const messages = {
      attachmentsFor: vi.fn().mockResolvedValue([
        { id: 'a1', fileId: 'f1', kind: 'voice', transcriptStatus: 'pending' },
        { id: 'a2', fileId: 'f2', kind: 'voice', transcriptStatus: 'none' },
        { id: 'a3', fileId: 'f3', kind: 'image', transcriptStatus: null },
      ]),
    };
    const service = {
      isAvailable: vi.fn(() => true),
      isConversationConfidential: vi.fn().mockResolvedValue(false),
    };
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };

    const handler = new VoiceTranscribeOnSentHandler(
      messages as never,
      service as never,
      queue as never,
    );
    await handler.handle({
      id: 'ev-1',
      type: CHAT_EVENTS.MESSAGE_SENT,
      actorId: 'u-1',
      aggregateType: 'conversation',
      aggregateId: 'conv-1',
      payload: { conversationId: 'conv-1', messageId: 'msg-1' },
      createdAt: new Date().toISOString(),
    });

    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).toHaveBeenCalledWith('a1', 'f1');
  });

  it('пропускает постановку в очередь для конфиденциальной беседы (#1711)', async () => {
    const messages = { attachmentsFor: vi.fn() };
    const service = {
      isAvailable: vi.fn(() => true),
      isConversationConfidential: vi.fn().mockResolvedValue(true),
    };
    const queue = { enqueue: vi.fn() };
    const handler = new VoiceTranscribeOnSentHandler(
      messages as never,
      service as never,
      queue as never,
    );

    await handler.handle({
      id: 'ev-conf',
      type: CHAT_EVENTS.MESSAGE_SENT,
      actorId: 'u-1',
      aggregateType: 'conversation',
      aggregateId: 'conv-secret',
      payload: { conversationId: 'conv-secret', messageId: 'msg-secret' },
      createdAt: new Date().toISOString(),
    });

    expect(messages.attachmentsFor).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('не читает БД и не ставит задачи при выключенном STT', async () => {
    const messages = { attachmentsFor: vi.fn() };
    const service = { isAvailable: vi.fn(() => false) };
    const queue = { enqueue: vi.fn() };
    const handler = new VoiceTranscribeOnSentHandler(
      messages as never,
      service as never,
      queue as never,
    );

    await handler.handle({
      id: 'ev-2',
      type: CHAT_EVENTS.MESSAGE_SENT,
      actorId: 'u-1',
      aggregateType: 'conversation',
      aggregateId: 'conv-1',
      payload: { conversationId: 'conv-1', messageId: 'msg-1' },
      createdAt: new Date().toISOString(),
    });

    expect(messages.attachmentsFor).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});
