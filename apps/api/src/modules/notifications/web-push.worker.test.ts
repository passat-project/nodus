import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WebPushQueue } from './web-push.queue.js';
import { WebPushWorker } from './web-push.worker.js';

describe('WebPushQueue и WebPushWorker (#1283, ADR-0064)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...savedEnv, WEB_PUSH_ENABLED: 'false' };
    vi.clearAllMocks();
  });

  it('при WEB_PUSH_ENABLED=false очередь не подключается к Redis и работает как no-op (I11)', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new WebPushQueue(logger as never);
    await expect(queue.enqueue('n-1', 0)).resolves.toBeUndefined();
    await expect(queue.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('воркер пропускает отсутствующие и уже прочитанные уведомления и доставляет живые', async () => {
    const repo = { findRaw: vi.fn() };
    const webPush = {
      isConfigured: vi.fn().mockReturnValue(false),
      sendForNotification: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const worker = new WebPushWorker(repo as never, webPush as never, logger as never);

    // При выключенном Web Push onModuleInit не поднимает Redis-воркер
    worker.onModuleInit();

    repo.findRaw.mockResolvedValueOnce(null);
    expect(await worker.process('missing', 0)).toBe('skipped');

    repo.findRaw.mockResolvedValueOnce({ id: 'read-1', read_at: new Date() });
    expect(await worker.process('read-1', 0)).toBe('skipped');

    const liveRow = { id: 'live-1', read_at: null, priority: 'high' };
    repo.findRaw.mockResolvedValueOnce(liveRow);
    expect(await worker.process('live-1', 0)).toBe('processed');
    expect(webPush.sendForNotification).toHaveBeenCalledWith(liveRow, 0);

    await worker.onModuleDestroy();
  });
});
