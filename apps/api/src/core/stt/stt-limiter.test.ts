import { describe, expect, it } from 'vitest';

import { SttLimiter } from './stt-limiter.js';

/** Тесты общего слота STT (#1241/#1300). */

describe('SttLimiter', () => {
  it('не выдаёт второй слот и передаёт его ожидающему', async () => {
    const limiter = new SttLimiter();
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);

    const order: string[] = [];
    const first = limiter.acquire().then(() => order.push('first'));
    const second = limiter.acquire().then(() => order.push('second'));
    limiter.release();
    await first;
    expect(order).toEqual(['first']);
    expect(limiter.tryAcquire()).toBe(false); // второй держит слот
    limiter.release();
    await second;
    expect(order).toEqual(['first', 'second']);
    expect(limiter.tryAcquire()).toBe(false); // второй ещё держит слот
    limiter.release();
    expect(limiter.tryAcquire()).toBe(true);
  });

  it('release без ожидающих освобождает слот', () => {
    const limiter = new SttLimiter();
    expect(limiter.tryAcquire()).toBe(true);
    limiter.release();
    expect(limiter.tryAcquire()).toBe(true);
  });

  it('поддерживает несколько слотов (лимит приёма аудио)', () => {
    const limiter = new SttLimiter(2);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
    limiter.release();
    expect(limiter.tryAcquire()).toBe(true);
  });

  it('tryAcquire не обгоняет очередь ожидающих', async () => {
    const limiter = new SttLimiter();
    expect(limiter.tryAcquire()).toBe(true);
    const waiting = limiter.acquire();
    expect(limiter.tryAcquire()).toBe(false);
    limiter.release();
    await waiting;
    expect(limiter.tryAcquire()).toBe(false);
    limiter.release();
  });
});
