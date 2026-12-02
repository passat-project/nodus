import { describe, expect, it } from 'vitest';

import { runningTimerSchema, timeEntrySchema, type RunningTimer } from './task-time.schemas.js';

const TASK_REF = { id: '3f6f2e11-7f2a-4e24-a2a1-0bb1f6f2d001', number: 7, title: 'Задача' };
const USER_REF = {
  id: '3f6f2e11-7f2a-4e24-a2a1-0bb1f6f2d002',
  displayName: 'Боб',
  avatarUrl: null,
};

function runningTimer(overrides: Record<string, unknown> = {}): RunningTimer {
  return {
    entryId: '3f6f2e11-7f2a-4e24-a2a1-0bb1f6f2d003',
    task: TASK_REF,
    startedAt: '2026-11-30T10:00:00.000Z',
    state: 'running',
    accumulatedSeconds: 0,
    pausedAt: null,
    elapsedSeconds: 180,
    ...overrides,
  };
}

describe('runningTimerSchema (#1049)', () => {
  it('принимает running и paused состояния', () => {
    expect(runningTimerSchema.safeParse(runningTimer()).success).toBe(true);
    expect(
      runningTimerSchema.safeParse(
        runningTimer({
          state: 'paused',
          accumulatedSeconds: 600,
          pausedAt: '2026-11-30T10:05:00.000Z',
          elapsedSeconds: 600,
        }),
      ).success,
    ).toBe(true);
  });

  it('отклоняет неизвестное состояние и отрицательные секунды', () => {
    expect(runningTimerSchema.safeParse(runningTimer({ state: 'stopped' })).success).toBe(false);
    expect(runningTimerSchema.safeParse(runningTimer({ accumulatedSeconds: -1 })).success).toBe(
      false,
    );
    expect(runningTimerSchema.safeParse(runningTimer({ elapsedSeconds: -1 })).success).toBe(false);
  });

  it('требует полную форму — старый DTO из трёх полей не проходит', () => {
    expect(
      runningTimerSchema.safeParse({
        entryId: '3f6f2e11-7f2a-4e24-a2a1-0bb1f6f2d003',
        task: TASK_REF,
        startedAt: '2026-11-30T10:00:00.000Z',
      }).success,
    ).toBe(false);
  });

  it('pausedAt nullable, но не произвольная строка', () => {
    expect(runningTimerSchema.safeParse(runningTimer({ pausedAt: null })).success).toBe(true);
    expect(runningTimerSchema.safeParse(runningTimer({ pausedAt: 'вчера' })).success).toBe(false);
  });
});

describe('timeEntrySchema (#1049)', () => {
  function entry(overrides: Record<string, unknown> = {}) {
    return {
      id: '3f6f2e11-7f2a-4e24-a2a1-0bb1f6f2d003',
      taskId: TASK_REF.id,
      user: USER_REF,
      minutes: 15,
      date: '2026-11-30',
      method: 'timer',
      startedAt: '2026-11-30T10:00:00.000Z',
      endedAt: '2026-11-30T10:15:00.000Z',
      pausedAt: null,
      accumulatedSeconds: 0,
      comment: null,
      createdAt: '2026-11-30T10:00:00.000Z',
      ...overrides,
    };
  }

  it('принимает запись с полями паузы', () => {
    expect(timeEntrySchema.safeParse(entry()).success).toBe(true);
    expect(
      timeEntrySchema.safeParse(
        entry({ pausedAt: '2026-11-30T10:05:00.000Z', accumulatedSeconds: 300 }),
      ).success,
    ).toBe(true);
  });

  it('ручная запись тоже несёт поля (pausedAt null, accumulated 0)', () => {
    expect(
      timeEntrySchema.safeParse(
        entry({ method: 'manual', startedAt: null, endedAt: null, pausedAt: null }),
      ).success,
    ).toBe(true);
  });

  it('отклоняет отрицательное накопленное', () => {
    expect(timeEntrySchema.safeParse(entry({ accumulatedSeconds: -5 })).success).toBe(false);
  });
});
