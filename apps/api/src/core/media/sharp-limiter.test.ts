import { describe, expect, it } from 'vitest';

import { runWithSharpSlot } from './sharp-limiter.js';

describe('runWithSharpSlot (#1431)', () => {
  it('ограничивает параллелизм до 2 одновременных задач и освобождает слот при ошибке', async () => {
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];

    const makeTask = (shouldFail = false) =>
      runWithSharpSlot(
        () =>
          new Promise<string>((resolve, reject) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            releases.push(() => {
              active -= 1;
              if (shouldFail) reject(new Error('boom'));
              else resolve('ok');
            });
          }),
      );

    const p1 = makeTask(false);
    const p2 = makeTask(true);
    const p3 = makeTask(false);

    // Третья задача ждёт освобождения одного из 2 слотов.
    await Promise.resolve();
    expect(maxActive).toBe(2);
    expect(releases).toHaveLength(2);

    // Ошибка во второй задаче всё равно освобождает слот для третьей.
    releases[1]!();
    await expect(p2).rejects.toThrow('boom');
    await Promise.resolve();
    expect(releases).toHaveLength(3);

    releases[0]!();
    releases[2]!();
    expect(await Promise.all([p1, p3])).toEqual(['ok', 'ok']);
    expect(maxActive).toBe(2);
  });
});
