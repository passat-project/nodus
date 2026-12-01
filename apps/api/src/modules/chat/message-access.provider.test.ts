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
