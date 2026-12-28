import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { TimeService } from './time.service.js';

/** Юнит-тесты политики стадий и проверки `canLogTime` в `TimeService` (#1974). */
describe('TimeService + политика стадий (#1974)', () => {
  const USER = { id: 'bob', displayName: 'Боб', permissions: [] } as unknown as AuthUser;
  const BASE_ROW = {
    id: 't1',
    number: 7,
    title: 'Задача',
    creatorId: 'alice',
    assigneeId: 'bob',
    participants: [],
  };

  /** Собирает `TimeService` с подменёнными зависимостями для изолированной проверки контрактов. */
  function createService(tx: unknown, eventBus: unknown, query: unknown, repo: unknown) {
    return new TimeService(
      { run: (fn: (t: unknown) => unknown) => fn(tx) } as never,
      eventBus as never,
      query as never,
      repo as never,
      { numberOf: vi.fn().mockResolvedValue(7) } as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
    );
  }

  /** Базовая запись приостановленного таймера для тестов `resume`. */
  function makePausedEntry(userId: string) {
    return {
      id: 'e1',
      taskId: 't1',
      userId,
      method: 'timer',
      startedAt: new Date('2026-12-28T10:00:00Z'),
      endedAt: null,
      pausedAt: new Date('2026-12-28T10:02:00Z'),
      accumulatedSeconds: 120,
      task: { id: 't1', number: 7, title: 'Задача' },
    };
  }

  it('start отклоняет задачу вне «В работе» (409) и НЕ останавливает текущий таймер', async () => {
    const repo = {
      findRunningTimer: vi.fn().mockResolvedValue({
        id: 'e1',
        taskId: 't-active',
        userId: 'bob',
        method: 'timer',
        startedAt: new Date('2026-12-28T10:00:00Z'),
        endedAt: null,
        pausedAt: null,
        accumulatedSeconds: 0,
      }),
      lockTask: vi.fn(),
      lockUserTimer: vi.fn(),
      closeTimer: vi.fn(),
      createTimer: vi.fn(),
    };
    const eventBus = { emit: vi.fn() };
    const query = {
      visibleRow: vi.fn().mockResolvedValue({
        ...BASE_ROW,
        id: 't-backlog',
        systemState: 'backlog',
        workflowId: 'wf-1',
      }),
    };
    const tx = { workflowStage: { findFirst: vi.fn().mockResolvedValue({ id: 's-active' }) } };
    const service = createService(tx, eventBus, query, repo);

    await expect(service.start(USER, 't-backlog')).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE,
    });
    expect(repo.closeTimer).not.toHaveBeenCalled();
    expect(repo.createTimer).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('resume отклоняет возобновление, если задача уже переведена из «В работе» (409)', async () => {
    const repo = {
      findRunningTimerWithTaskInTx: vi.fn().mockResolvedValue(makePausedEntry('bob')),
      resumeTimer: vi.fn(),
    };
    const eventBus = { emit: vi.fn() };
    const query = {
      visibleRow: vi.fn().mockResolvedValue({
        ...BASE_ROW,
        systemState: 'done',
        workflowId: 'wf-1',
      }),
    };
    const service = createService({}, eventBus, query, repo);

    await expect(service.resume(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE,
    });
    expect(repo.resumeTimer).not.toHaveBeenCalled();
  });

  it('resume отклоняет пользователя без права canLogTime (403 FORBIDDEN до проверки стадии)', async () => {
    const observerUser = {
      id: 'obs',
      displayName: 'Наблюдатель',
      permissions: [],
    } as unknown as AuthUser;
    const repo = {
      findRunningTimerWithTaskInTx: vi.fn().mockResolvedValue(makePausedEntry('obs')),
      resumeTimer: vi.fn(),
    };
    const eventBus = { emit: vi.fn() };
    const query = {
      visibleRow: vi.fn().mockResolvedValue({
        ...BASE_ROW,
        systemState: 'done',
        workflowId: 'wf-1',
        participants: [{ userId: 'obs', role: 'observer' }],
      }),
    };
    const service = createService({}, eventBus, query, repo);

    await expect(service.resume(observerUser)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(repo.resumeTimer).not.toHaveBeenCalled();
  });
});
