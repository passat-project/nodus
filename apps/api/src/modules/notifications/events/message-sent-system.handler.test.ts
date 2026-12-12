import { CHAT_SYSTEM_AUTHOR_ID } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { MessageSentHandler } from './message-sent.handler.js';

const CONV = '11111111-1111-1111-1111-111111111111';
const AUTHOR = '22222222-2222-2222-2222-222222222222';
const MSG = '44444444-4444-4444-4444-444444444444';
const EVENT_ID = '55555555-5555-5555-5555-555555555555';

describe('MessageSentHandler — пропуск системных и служебных блоков (#733)', () => {
  it('не создаёт уведомлений и не вызывает stopRepeats для kind=system, блоков и сентинела', async () => {
    const repo = { stopRepeats: vi.fn() };
    const service = { conversationState: vi.fn() };
    const handler = new MessageSentHandler(
      service as never,
      repo as never,
      { run: vi.fn() } as never,
      { emit: vi.fn() } as never,
      { isEnabled: vi.fn().mockResolvedValue(true) } as never,
      { setContext: vi.fn(), debug: vi.fn() } as never,
    );

    const make = (extra: Record<string, unknown>) => ({
      id: EVENT_ID,
      type: 'chat.message_sent',
      actorId: AUTHOR,
      payload: {
        conversationId: CONV,
        messageId: MSG,
        seq: 1,
        authorId: AUTHOR,
        threadRootId: null,
        urgent: false,
        ...extra,
      },
      aggregateType: 'conversation',
      aggregateId: CONV,
      occurredAt: new Date().toISOString(),
    });

    await handler.handle(make({ message: { kind: 'system', text: 'лог' } }) as never);
    await handler.handle(make({ message: { kind: 'task_transition', text: 'причина' } }) as never);
    await handler.handle(make({ authorId: CHAT_SYSTEM_AUTHOR_ID }) as never);

    expect(repo.stopRepeats).not.toHaveBeenCalled();
    expect(service.conversationState).not.toHaveBeenCalled();
  });
});
