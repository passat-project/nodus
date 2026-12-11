import { describe, expect, it } from 'vitest';

import { runWithSharpSlot } from './sharp-limiter.js';

describe('runWithSharpSlot (#1431)', () => {
  it('строго удерживает лимит 2 слотов и порядок FIFO даже при немедленной постановке новой задачи в .then()', async () => {
    let running = 0;
    let maxRunning = 0;
    const order: string[] = [];
    const gates: Array<() => void> = [];

    const makeJob = (name: string) =>
      runWithSharpSlot(async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        order.push(`start:${name}`);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
        running -= 1;
        order.push(`end:${name}`);
      });

    // Занимаем оба слота (j1, j2) и ставим j3 в очередь.
    const j1 = makeJob('j1');
    const j2 = makeJob('j2');
    const j3 = makeJob('j3');

    // Сразу в .then() освобождаемой j1 пробуем вклиниться с j4 — j3 обязан запуститься раньше,
    // а число одновременных задач ни на микротаск не должно превысить 2.
    let j4: Promise<void> | undefined;
    const j1Done = j1.then(() => {
      j4 = makeJob('j4');
    });

    // Отпускаем j1 → слот атомарно переходит j3.
    gates.shift()!();
    await j1Done;
    await Promise.resolve();
    expect(maxRunning).toBe(2);
    expect(order.indexOf('start:j3')).toBeGreaterThan(-1);
    expect(order.indexOf('start:j4')).toBe(-1);

    // Отпускаем j2 → стартует j4, затем завершаем j3 и j4.
    gates.shift()!();
    await j2;
    await Promise.resolve();
    expect(maxRunning).toBe(2);
    gates.shift()!();
    await j3;
    gates.shift()!();
    await j4;

    expect(maxRunning).toBe(2);
    expect(order.indexOf('start:j3')).toBeLessThan(order.indexOf('start:j4'));
  });
});
