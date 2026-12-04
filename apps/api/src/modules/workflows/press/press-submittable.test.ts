import { describe, expect, it } from 'vitest';

import { submittableIdsOfRound } from './press-submittable.js';

/**
 * Юнит-тесты вычисления доступной коллективной кнопки раунда (`submittableIdsOfRound`, PERF-01).
 */

const TR = 'tr-1';
const BASE_CONFIG = {
  sources: [{ kind: 'coexecutors' }],
  quorum: { kind: 'all' },
  order: 'parallel',
  excludeAuthor: false,
};

describe('submittableIdsOfRound (#434, PERF-01)', () => {
  it('без открытого раунда или для чужого/завершившего участника возвращает пустое множество', () => {
    expect(submittableIdsOfRound(null, 'u1').size).toBe(0);
    expect(
      submittableIdsOfRound(
        {
          entityId: 'e1',
          transitionId: TR,
          config: BASE_CONFIG,
          entries: [{ userId: 'u1', order: 0, state: 'pressed' }],
        },
        'u1',
      ).size,
    ).toBe(0);
  });

  it('в параллельном раунде доступны состояния waiting и returned', () => {
    const round = {
      entityId: 'e1',
      transitionId: TR,
      config: BASE_CONFIG,
      entries: [
        { userId: 'u1', order: 0, state: 'waiting' },
        { userId: 'u2', order: 1, state: 'returned' },
      ],
    };
    expect([...submittableIdsOfRound(round, 'u1')]).toEqual([TR]);
    expect([...submittableIdsOfRound(round, 'u2')]).toEqual([TR]);
  });

  it('в последовательном раунде (sequential) кнопку может нажать только первый ожидающий по order', () => {
    const round = {
      entityId: 'e1',
      transitionId: TR,
      config: { ...BASE_CONFIG, order: 'sequential' },
      entries: [
        { userId: 'u2', order: 2, state: 'waiting' },
        { userId: 'u1', order: 1, state: 'returned' },
        { userId: 'u0', order: 0, state: 'pressed' },
      ],
    };
    expect([...submittableIdsOfRound(round, 'u1')]).toEqual([TR]);
    expect(submittableIdsOfRound(round, 'u2').size).toBe(0);
  });
});
