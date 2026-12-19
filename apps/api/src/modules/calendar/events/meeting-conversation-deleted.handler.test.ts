import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@nodus/contracts';

import type { MeetingsRepository } from '../meetings/meetings.repository.js';
import { MeetingConversationDeletedHandler } from './meeting-conversation-deleted.handler.js';

describe('MeetingConversationDeletedHandler', () => {
  it('сбрасывает conversation_id у встреч при удалении беседы', async () => {
    const clearConversationId = vi.fn().mockResolvedValue(undefined);
    const handler = new MeetingConversationDeletedHandler({
      clearConversationId,
    } as unknown as MeetingsRepository);

    await handler.handle({
      payload: { conversationId: 'conv-1' },
    } as DomainEvent<{ conversationId?: string }>);

    expect(clearConversationId).toHaveBeenCalledWith('conv-1');
  });

  it('игнорирует событие без строкового conversationId', async () => {
    const clearConversationId = vi.fn().mockResolvedValue(undefined);
    const handler = new MeetingConversationDeletedHandler({
      clearConversationId,
    } as unknown as MeetingsRepository);

    await handler.handle({
      payload: {},
    } as DomainEvent<{ conversationId?: string }>);

    expect(clearConversationId).not.toHaveBeenCalled();
  });
});
