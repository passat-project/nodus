import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { VoiceListenService } from './voice-listen.service.js';

const CONV_ID = '00000000-0000-4000-8000-000000000001';
const MSG_ID = '00000000-0000-4000-8000-000000000002';
const AUTHOR_ID = '00000000-0000-4000-8000-000000000010';
const VIEWER_ID = '00000000-0000-4000-8000-000000000020';
const TX = {} as TransactionClient;

function makeFixture() {
  const conversations = { findMembership: vi.fn() };
  const messages = { findByIdInConversation: vi.fn(), attachmentsFor: vi.fn() };
  const listens = { markListened: vi.fn() };
  const eventBus = { emit: vi.fn() };
  const txRunner = { run: vi.fn((fn: (tx: TransactionClient) => Promise<unknown>) => fn(TX)) };
  const service = new VoiceListenService(
    conversations as never,
    messages as never,
    listens as never,
    txRunner as never,
    eventBus as never,
  );
  return { service, conversations, messages, listens, eventBus };
}

describe('VoiceListenService (#1172)', () => {
  it('отказывает 404 не-участнику беседы (I8)', async () => {
    const { service, conversations } = makeFixture();
    conversations.findMembership.mockResolvedValue(null);
    await expect(service.markListened(VIEWER_ID, CONV_ID, MSG_ID)).rejects.toThrow(
      'Conversation not found',
    );
  });

  it('отказывает 404, если у сообщения нет голосового вложения', async () => {
    const { service, conversations, messages } = makeFixture();
    conversations.findMembership.mockResolvedValue({ userId: VIEWER_ID });
    messages.findByIdInConversation.mockResolvedValue({
      id: MSG_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      obliterated: false,
    });
    messages.attachmentsFor.mockResolvedValue([{ kind: 'file' }]);
    await expect(service.markListened(VIEWER_ID, CONV_ID, MSG_ID)).rejects.toThrow(
      'Voice attachment not found',
    );
  });

  it('пишет отметку и эмитит chat.voice_listened в outbox только при первом прослушивании', async () => {
    const { service, conversations, messages, listens, eventBus } = makeFixture();
    conversations.findMembership.mockResolvedValue({ userId: VIEWER_ID });
    messages.findByIdInConversation.mockResolvedValue({
      id: MSG_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      obliterated: false,
    });
    messages.attachmentsFor.mockResolvedValue([{ kind: 'voice' }]);
    listens.markListened.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const first = await service.markListened(VIEWER_ID, CONV_ID, MSG_ID);
    expect(first).toEqual({ messageId: MSG_ID, listened: true });
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.VOICE_LISTENED,
      { userId: VIEWER_ID, conversationId: CONV_ID, messageId: MSG_ID },
      { actorId: VIEWER_ID, aggregateType: 'conversation', aggregateId: CONV_ID },
    );

    const second = await service.markListened(VIEWER_ID, CONV_ID, MSG_ID);
    expect(second).toEqual({ messageId: MSG_ID, listened: true });
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });

  it('не создаёт запись и событие, когда автор открывает своё голосовое', async () => {
    const { service, conversations, messages, listens, eventBus } = makeFixture();
    conversations.findMembership.mockResolvedValue({ userId: AUTHOR_ID });
    messages.findByIdInConversation.mockResolvedValue({
      id: MSG_ID,
      authorId: AUTHOR_ID,
      deletedAt: null,
      obliterated: false,
    });
    messages.attachmentsFor.mockResolvedValue([{ kind: 'voice' }]);

    const res = await service.markListened(AUTHOR_ID, CONV_ID, MSG_ID);
    expect(res).toEqual({ messageId: MSG_ID, listened: true });
    expect(listens.markListened).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
