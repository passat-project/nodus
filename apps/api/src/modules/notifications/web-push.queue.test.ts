import { afterEach, describe, expect, it, vi } from 'vitest';

import { WebPushQueue } from './web-push.queue.js';

describe('WebPushQueue (#1283 / #1439)', () => {
  const originalEnabled = process.env.WEB_PUSH_ENABLED;

  afterEach(() => {
    if (originalEnabled === undefined) delete process.env.WEB_PUSH_ENABLED;
    else process.env.WEB_PUSH_ENABLED = originalEnabled;
  });

  it('возвращает isConfigured() === false и работает как no-op при выключенном WEB_PUSH_ENABLED', async () => {
    process.env.WEB_PUSH_ENABLED = 'false';
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new WebPushQueue(logger as never);

    expect(queue.isConfigured()).toBe(false);
    await expect(queue.enqueue('n-1', 0)).resolves.toBeUndefined();
    await expect(queue.enqueueBatch(['n-1', 'n-2'], 0)).resolves.toBeUndefined();
    await queue.onModuleDestroy();
  });
});
