import { describe, expect, it } from 'vitest';

import { openRoundSummaryOf, submittableIdsOfRound } from './press-submittable.js';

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

describe('openRoundSummaryOf (#1360)', () => {
  it('возвращает null без раунда или если все участники сняты (excluded)', () => {
    expect(openRoundSummaryOf(null, 'u1')).toBeNull();
    expect(
      openRoundSummaryOf(
        {
          entityId: 'e1',
          stageId: 'st-1',
          transitionId: TR,
          transitionName: 'Завершить',
          config: BASE_CONFIG,
          entries: [{ userId: 'u1', order: 0, state: 'excluded' }],
        },
        'u1',
      ),
    ).toBeNull();
  });

  it('считает pressed/total без excluded и корректно различает myState и canSubmit', () => {
    const round = {
      entityId: 'e1',
      stageId: 'st-1',
      transitionId: TR,
      transitionName: 'Завершить',
      config: BASE_CONFIG,
      entries: [
        { userId: 'u1', order: 0, state: 'pressed' },
        { userId: 'u2', order: 1, state: 'waiting' },
        { userId: 'u3', order: 2, state: 'returned' },
        { userId: 'u4', order: 3, state: 'excluded' },
      ],
    };
    expect(openRoundSummaryOf(round, 'u1')).toEqual({
      stageId: 'st-1',
      transitionId: TR,
      transitionName: 'Завершить',
      pressed: 1,
      total: 3,
      canSubmit: false,
      myState: 'pressed',
    });
    expect(openRoundSummaryOf(round, 'u2')).toEqual({
      stageId: 'st-1',
      transitionId: TR,
      transitionName: 'Завершить',
      pressed: 1,
      total: 3,
      canSubmit: true,
      myState: 'waiting',
    });
    expect(openRoundSummaryOf(round, 'viewer')).toEqual({
      stageId: 'st-1',
      transitionId: TR,
      transitionName: 'Завершить',
      pressed: 1,
      total: 3,
      canSubmit: false,
      myState: null,
    });
  });
});
