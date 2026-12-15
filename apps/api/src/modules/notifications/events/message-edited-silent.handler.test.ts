import { describe, expect, it, vi } from 'vitest';

import { MessageEditedHandler } from './message-edited.handler.js';

describe('MessageEditedHandler — тихие правки (#495)', () => {
  it('пропускает silent: true без создания уведомлений', async () => {
    const service = { conversationState: vi.fn() };
    const handler = new MessageEditedHandler(
      service as never,
      {} as never,
      {} as never,
      {} as never,
      { isEnabled: vi.fn(async () => true) } as never,
      { setContext: vi.fn(), debug: vi.fn() } as never,
    );

    await handler.handle({
      id: '00000000-0000-4000-8000-000000000001',
      type: 'chat.message_edited',
      actorId: '00000000-0000-4000-8000-000000000002',
      createdAt: new Date().toISOString(),
      payload: {
        conversationId: '00000000-0000-4000-8000-000000000003',
        messageId: '00000000-0000-4000-8000-000000000004',
        authorId: '00000000-0000-4000-8000-000000000002',
        text: 'Прикрепил файлы к задаче: a.pdf, b.pdf',
        seq: 9,
        silent: true,
      },
    });

    expect(service.conversationState).not.toHaveBeenCalled();
  });
});
