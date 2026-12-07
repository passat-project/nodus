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

  it('ставит в очередь все не-low и не-silent уведомления из компактного формата { shared, recipients }', async () => {
    await handler.handle({
      id: 'ev-1',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        recipients: [
          { notificationId: 'n-urgent', priority: 'urgent' },
          { notificationId: 'n-high', priority: 'high' },
          { notificationId: 'n-low', priority: 'low' },
          { notificationId: 'n-dnd', priority: 'high', silent: true },
        ],
      },
    } as never);

    expect(webPushQueue.enqueueBatch).toHaveBeenCalledWith(['n-urgent', 'n-high'], 0);
  });

  it('поддерживает legacy-формат { items } и пропускает при выключенном флаге notifications', async () => {
    await handler.handle({
      id: 'ev-2',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: {
        items: [
          { snapshot: { notificationId: 'n-1', priority: 'medium' }, attempt: 0 },
          { snapshot: { notificationId: 'n-2', priority: 'low' }, attempt: 0 },
        ],
      },
    } as never);
    expect(webPushQueue.enqueueBatch).toHaveBeenCalledWith(['n-1'], 0);

    webPushQueue.enqueueBatch.mockClear();
    featureFlags.isEnabled.mockResolvedValueOnce(false);
    await handler.handle({
      id: 'ev-3',
      type: NOTIFICATION_EVENTS.DISPATCH_BATCH,
      payload: { recipients: [{ notificationId: 'n-3', priority: 'urgent' }] },
    } as never);
    expect(webPushQueue.enqueueBatch).not.toHaveBeenCalled();
  });
});
