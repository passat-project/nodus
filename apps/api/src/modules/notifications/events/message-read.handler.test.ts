import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageReadHandler } from './message-read.handler.js';

/** Тесты `MessageReadHandler` (#1624): точный проброс `threadRootId` (лента ≠ тред ≠ legacy). */
describe('MessageReadHandler (#1624)', () => {
  const service = { markReadBySource: vi.fn() };
  const featureFlags = { isEnabled: vi.fn() };
  let handler: MessageReadHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    featureFlags.isEnabled.mockResolvedValue(true);
    service.markReadBySource.mockResolvedValue(1);
    handler = new MessageReadHandler(service as never, featureFlags as never);
  });

  it('передаёт null для ленты, uuid для треда и undefined для старого события без поля', async () => {
    await handler.handle({
      id: 'e1',
      type: 'chat.message_read',
      payload: { conversationId: 'c1', userId: 'u1', upToSeq: 10, threadRootId: null },
    } as never);
    expect(service.markReadBySource).toHaveBeenLastCalledWith('u1', 'c1', 10, null);

    await handler.handle({
      id: 'e2',
      type: 'chat.message_read',
      payload: { conversationId: 'c1', userId: 'u1', upToSeq: 12, threadRootId: 'root-1' },
    } as never);
    expect(service.markReadBySource).toHaveBeenLastCalledWith('u1', 'c1', 12, 'root-1');

    await handler.handle({
      id: 'e3',
      type: 'chat.message_read',
      payload: { conversationId: 'c1', userId: 'u1', upToSeq: 15 },
    } as never);
    expect(service.markReadBySource).toHaveBeenLastCalledWith('u1', 'c1', 15, undefined);
  });
});
