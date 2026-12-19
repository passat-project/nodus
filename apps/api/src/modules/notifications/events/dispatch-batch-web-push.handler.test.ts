import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { DispatchBatchWebPushHandler } from './dispatch-batch-web-push.handler.js';

describe('DispatchBatchWebPushHandler (групповые и массовые Web Push, #1283)', () => {
  const featureFlags = { isEnabled: vi.fn() };
  const webPushQueue = { enqueueBatch: vi.fn() };
  let handler: DispatchBatchWebPushHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    featureFlags.isEnabled.mockResolvedValue(true);
    webPushQueue.enqueueBatch.mockResolvedValue(undefined);
    handler = new DispatchBatchWebPushHandler(featureFlags as never, webPushQueue as never);
  });

  it('ставит в очередь не-low, не-silent и не входящие в WEB_PUSH_EXCLUDED_KINDS из компактного формата { shared, recipients }', async () => {
    await handler.handle({
      id: 'ev-1',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        shared: { conversationId: 'conv-1' },
        recipients: [
          { notificationId: 'n-urgent', priority: 'urgent', kind: 'urgent.message' },
          { notificationId: 'n-high', priority: 'high', kind: 'chat.mention' },
          { notificationId: 'n-edit', priority: 'medium', kind: 'chat.message_edited' },
          { notificationId: 'n-soon', priority: 'medium', kind: 'task.deadline_soon' },
          { notificationId: 'n-low', priority: 'low' },
          { notificationId: 'n-dnd', priority: 'high', silent: true },
        ],
      },
    } as never);

    expect(webPushQueue.enqueueBatch).toHaveBeenCalledWith(
      [
        { notificationId: 'n-urgent', userId: undefined, priority: 'urgent', isChat: true },
        { notificationId: 'n-high', userId: undefined, priority: 'high', isChat: true },
      ],
      0,
    );
  });

  it('поддерживает legacy-формат { items } и пропускает при выключенном флаге notifications', async () => {
    await handler.handle({
      id: 'ev-2',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        items: [
          {
            snapshot: { notificationId: 'n-1', priority: 'medium', conversationId: null },
            attempt: 0,
          },
          {
            snapshot: { notificationId: 'n-edit', priority: 'medium', kind: 'chat.message_edited' },
            attempt: 0,
          },
          { snapshot: { notificationId: 'n-2', priority: 'low' }, attempt: 0 },
        ],
      },
    } as never);
    expect(webPushQueue.enqueueBatch).toHaveBeenCalledWith(
      [{ notificationId: 'n-1', userId: undefined, priority: 'medium', isChat: false }],
      0,
    );

    webPushQueue.enqueueBatch.mockClear();
    featureFlags.isEnabled.mockResolvedValueOnce(false);
    await handler.handle({
      id: 'ev-3',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: { recipients: [{ notificationId: 'n-3', priority: 'urgent' }] },
    } as never);
    expect(webPushQueue.enqueueBatch).not.toHaveBeenCalled();
  });

  it('#1439: предфильтрует получателей по push_subscriptions одним запросом и не шлёт пустые задачи', async () => {
    const pushRepo = { findSubscribedUserIds: vi.fn() };
    const queueWithFlag = {
      isConfigured: vi.fn().mockReturnValue(true),
      enqueueBatch: vi.fn().mockResolvedValue(undefined),
    };
    const filteredHandler = new DispatchBatchWebPushHandler(
      featureFlags as never,
      queueWithFlag as never,
      pushRepo as never,
    );

    // 1. Из трёх получателей подписка есть только у u-2 (плюс legacy-запись без userId)
    pushRepo.findSubscribedUserIds.mockResolvedValueOnce(new Set(['u-2']));
    await filteredHandler.handle({
      id: 'ev-4',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        recipients: [
          { notificationId: 'n-1', userId: 'u-1', priority: 'high' },
          { notificationId: 'n-2', userId: 'u-2', priority: 'medium' },
          { notificationId: 'n-3', userId: 'u-3', priority: 'urgent' },
          { notificationId: 'n-legacy', priority: 'high' },
        ],
      },
    } as never);
    expect(pushRepo.findSubscribedUserIds).toHaveBeenCalledWith(['u-1', 'u-2', 'u-3']);
    expect(queueWithFlag.enqueueBatch).toHaveBeenCalledWith(
      [
        { notificationId: 'n-2', userId: 'u-2', priority: 'medium', isChat: false },
        { notificationId: 'n-legacy', userId: undefined, priority: 'high', isChat: false },
      ],
      0,
    );

    // 2. Ни у кого нет подписок → enqueueBatch вообще не вызывается
    queueWithFlag.enqueueBatch.mockClear();
    pushRepo.findSubscribedUserIds.mockResolvedValueOnce(new Set());
    await filteredHandler.handle({
      id: 'ev-5',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        recipients: [
          { notificationId: 'n-10', userId: 'u-10', priority: 'high' },
          { notificationId: 'n-11', userId: 'u-11', priority: 'medium' },
        ],
      },
    } as never);
    expect(queueWithFlag.enqueueBatch).not.toHaveBeenCalled();

    // 3. При выключенном Web Push не ходим ни в featureFlags, ни в pushRepo
    featureFlags.isEnabled.mockClear();
    pushRepo.findSubscribedUserIds.mockClear();
    queueWithFlag.isConfigured.mockReturnValueOnce(false);
    await filteredHandler.handle({
      id: 'ev-6',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: { recipients: [{ notificationId: 'n-12', userId: 'u-2', priority: 'urgent' }] },
    } as never);
    expect(featureFlags.isEnabled).not.toHaveBeenCalled();
    expect(pushRepo.findSubscribedUserIds).not.toHaveBeenCalled();
    expect(queueWithFlag.enqueueBatch).not.toHaveBeenCalled();
  });
});
