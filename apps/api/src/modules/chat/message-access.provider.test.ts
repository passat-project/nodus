import { describe, expect, it, vi } from 'vitest';

import { MessageAccessProvider } from './message-access.provider.js';

/** Живые файлы результата (#965): выбор внутри сообщения, пусто — все. */
function setup() {
  const prisma = { $queryRaw: vi.fn(async () => [{ count: 2 }]) };
  return { provider: new MessageAccessProvider(prisma as never), prisma };
}

describe('MessageAccessProvider.countResultAttachments (#965)', () => {
  it('считает живые вложения по сообщениям и выбранным файлам', async () => {
    const { provider, prisma } = setup();
    await expect(provider.countResultAttachments('t1', ['m1'], ['a1'])).resolves.toBe(2);
    expect(prisma.$queryRaw).toHaveBeenCalledOnce();
  });

  it('без сообщений — ноль без запроса', async () => {
    const { provider, prisma } = setup();
    await expect(provider.countResultAttachments('t1', [], ['a1'])).resolves.toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('MessageAccessProvider: непрочитанные сообщения задач (#2028)', () => {
  it('taskUnreadCounts возвращает пустую карту без SQL при пустом списке taskIds и собирает счётчики > 0', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      { task_id: 't-1', unread_count: 3 },
      { task_id: 't-2', unread_count: 0 },
      { task_id: 't-3', unread_count: 12 },
    ]);
    const provider = new MessageAccessProvider({ $queryRaw: queryRaw } as never);

    expect(await provider.taskUnreadCounts([], 'u-1')).toEqual(new Map());
    expect(queryRaw).not.toHaveBeenCalled();

    const map = await provider.taskUnreadCounts(['t-1', 't-2', 't-3', 't-1'], 'u-1');
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(map.get('t-1')).toBe(3);
    expect(map.has('t-2')).toBe(false);
    expect(map.get('t-3')).toBe(12);
  });

  it('unreadTaskIds возвращает список id незакрытых задач с непрочитанными сообщениями', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ task_id: 't-10' }, { task_id: 't-20' }]);
    const provider = new MessageAccessProvider({ $queryRaw: queryRaw } as never);

    const ids = await provider.unreadTaskIds('u-1');
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(ids).toEqual(['t-10', 't-20']);
  });
});
