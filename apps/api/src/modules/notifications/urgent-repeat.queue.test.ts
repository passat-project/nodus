import { describe, expect, it, vi } from 'vitest';

import { UrgentRepeatQueue, urgentMaxSec, urgentRepeatSec } from './urgent-repeat.queue.js';

/** Экземпляр без Redis: подменяем внутреннюю BullMQ-очередь и логгер. */
function makeQueue() {
  const remove = vi.fn(async () => 1);
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const queue = Object.create(UrgentRepeatQueue.prototype) as UrgentRepeatQueue;
  const internals = queue as unknown as {
    queue: { remove: typeof remove };
    logger: typeof logger;
  };
  internals.queue = { remove };
  internals.logger = logger;
  return { queue, remove, logger };
}

describe('UrgentRepeatQueue.cancelMany (#1786)', () => {
  it('снимает начальный job и все возможные перепланирования по id уведомлений', async () => {
    const { queue, remove } = makeQueue();
    const attempts = Math.max(1, Math.ceil(urgentMaxSec() / Math.max(1, urgentRepeatSec()))) + 1;

    await queue.cancelMany(['n-1', 'n-2']);

    expect(remove).toHaveBeenCalledTimes(attempts * 2);
    expect(remove).toHaveBeenCalledWith('urgt-n-1');
    expect(remove).toHaveBeenCalledWith('urgt-n-1-2');
    expect(remove).toHaveBeenCalledWith(`urgt-n-1-${attempts}`);
    expect(remove).toHaveBeenCalledWith('urgt-n-2');
    expect(remove).toHaveBeenCalledWith(`urgt-n-2-${attempts}`);
  });

  it('пустой список — no-op', async () => {
    const { queue, remove } = makeQueue();
    await queue.cancelMany([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it('ошибка Redis не пробрасывается и логируется (best-effort)', async () => {
    const { queue, remove, logger } = makeQueue();
    remove.mockRejectedValueOnce(new Error('redis down'));

    await expect(queue.cancelMany(['n-1'])).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ count: 1, err: expect.any(Error) }),
      expect.any(String),
    );
  });
});
