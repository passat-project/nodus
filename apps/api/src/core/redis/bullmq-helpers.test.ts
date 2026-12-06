import { describe, expect, it, vi } from 'vitest';

import {
  isWorkersDisabled,
  prepareJobIdForEnqueue,
  readErrorBodySnippet,
} from './bullmq-helpers.js';

describe('bullmq-helpers (#1264)', () => {
  it('isWorkersDisabled распознаёт истинные и ложные значения флага', () => {
    expect(isWorkersDisabled({})).toBe(false);
    expect(isWorkersDisabled({ NODUS_WORKERS_DISABLED: '0' })).toBe(false);
    expect(isWorkersDisabled({ NODUS_WORKERS_DISABLED: 'false' })).toBe(false);
    expect(isWorkersDisabled({ NODUS_WORKERS_DISABLED: '1' })).toBe(true);
    expect(isWorkersDisabled({ NODUS_WORKERS_DISABLED: 'TRUE' })).toBe(true);
    expect(isWorkersDisabled({ NODUS_WORKERS_DISABLED: 'yes' })).toBe(true);
  });

  it('prepareJobIdForEnqueue удаляет failed и completed (при removeCompleted) и возвращает ready', async () => {
    const failedJob = {
      getState: vi.fn(async () => 'failed'),
      remove: vi.fn(async () => undefined),
    };
    const queueFailed = { getJob: vi.fn(async () => failedJob) };
    expect(await prepareJobIdForEnqueue(queueFailed, 'job-1')).toBe('ready');
    expect(failedJob.remove).toHaveBeenCalledOnce();

    const completedJob = {
      getState: vi.fn(async () => 'completed'),
      remove: vi.fn(async () => undefined),
    };
    const queueCompleted = { getJob: vi.fn(async () => completedJob) };
    expect(await prepareJobIdForEnqueue(queueCompleted, 'job-2', { removeCompleted: false })).toBe(
      'ready',
    );
    expect(completedJob.remove).not.toHaveBeenCalled();

    expect(await prepareJobIdForEnqueue(queueCompleted, 'job-2', { removeCompleted: true })).toBe(
      'ready',
    );
    expect(completedJob.remove).toHaveBeenCalledOnce();
  });

  it('prepareJobIdForEnqueue возвращает active для выполняющегося и повышает priority для waiting', async () => {
    const activeJob = {
      getState: vi.fn(async () => 'active'),
      remove: vi.fn(async () => undefined),
    };
    expect(await prepareJobIdForEnqueue({ getJob: vi.fn(async () => activeJob) }, 'job-a')).toBe(
      'active',
    );

    const waitingJob = {
      getState: vi.fn(async () => 'prioritized'),
      remove: vi.fn(async () => undefined),
      opts: { priority: 10 },
      changePriority: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => waitingJob) }, 'job-w', {
        priority: 2,
      }),
    ).toBe('reused');
    expect(waitingJob.changePriority).toHaveBeenCalledWith({ priority: 2 });

    // Более низкий приоритет (большее число) не понижает уже стоящую задачу.
    waitingJob.changePriority.mockClear();
    waitingJob.opts.priority = 1;
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => waitingJob) }, 'job-w', {
        priority: 10,
      }),
    ).toBe('reused');
    expect(waitingJob.changePriority).not.toHaveBeenCalled();

    // В BullMQ priority=0/undefined означает наивысший приоритет — понижать его нельзя (#1264).
    const topPriorityJob = {
      getState: vi.fn(async () => 'waiting'),
      remove: vi.fn(async () => undefined),
      opts: {},
      priority: 0,
      changePriority: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => topPriorityJob) }, 'job-top', {
        priority: 10,
      }),
    ).toBe('reused');
    expect(topPriorityJob.changePriority).not.toHaveBeenCalled();

    // Без opts.priority ожидающий джоб всё равно возвращает 'reused' (#1264).
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => topPriorityJob) }, 'job-top'),
    ).toBe('reused');
  });

  it('readErrorBodySnippet сжимает пробелы, обрезает длинный текст и глотает ошибку чтения', async () => {
    const okResp = new Response('  line1\n\t line2  ', { status: 500 });
    expect(await readErrorBodySnippet(okResp, 10)).toBe('line1 line…');

    const broken = {
      text: vi.fn(async () => {
        throw new Error('stream destroyed');
      }),
    } as unknown as Response;
    expect(await readErrorBodySnippet(broken)).toBe('');
  });

  it('читает актуальный existing.priority, не сбивает backoff и ловит гонку delayed→active в changeDelay (#1269)', async () => {
    // После прошлого `changePriority(1)` в BullMQ `existing.priority === 1`, а `opts.priority` остался `20`: понижать до 8 нельзя!
    const promotedJob = {
      getState: vi.fn(async () => 'waiting'),
      remove: vi.fn(async () => undefined),
      opts: { priority: 20 },
      priority: 1,
      changePriority: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => promotedJob) }, 'j-prio', {
        priority: 8,
      }),
    ).toBe('reused');
    expect(promotedJob.changePriority).not.toHaveBeenCalled();

    // Ретрающийся джоб (`attemptsMade > 0`) на exponential backoff НЕ ускоряется через changeDelay.
    const backoffJob = {
      getState: vi.fn(async () => 'delayed'),
      remove: vi.fn(async () => undefined),
      delay: 10_000,
      attemptsMade: 1,
      changeDelay: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => backoffJob) }, 'j-backoff', {
        shortenDelayMs: 0,
      }),
    ).toBe('reused');
    expect(backoffJob.changeDelay).not.toHaveBeenCalled();

    // Гонка `delayed → active`: changeDelay бросает JobNotInState, перепроверка getState() возвращает `'active'`.
    const racedJob = {
      getState: vi.fn().mockResolvedValueOnce('delayed').mockResolvedValueOnce('active'),
      remove: vi.fn(async () => undefined),
      delay: 120_000,
      attemptsMade: 0,
      changeDelay: vi.fn(async () => {
        throw new Error('JobNotInState');
      }),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => racedJob) }, 'j-race', {
        shortenDelayMs: 5_000,
      }),
    ).toBe('active');

    // Повышение приоритета до 0 (наивысший) разрешено, а джоб с остатком 2 с не продлевается до 5 с (#1269).
    const promoteToZero = {
      getState: vi.fn(async () => 'prioritized'),
      remove: vi.fn(async () => undefined),
      priority: 10,
      changePriority: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => promoteToZero) }, 'j-zero', {
        priority: 0,
      }),
    ).toBe('reused');
    expect(promoteToZero.changePriority).toHaveBeenCalledWith({ priority: 0 });

    const almostDueJob = {
      getState: vi.fn(async () => 'delayed'),
      remove: vi.fn(async () => undefined),
      delay: 120_000,
      opts: { delay: 120_000 },
      timestamp: Date.now() - 118_000,
      attemptsMade: 0,
      changeDelay: vi.fn(async () => undefined),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => almostDueJob) }, 'j-due', {
        shortenDelayMs: 5_000,
      }),
    ).toBe('reused');
    expect(almostDueJob.changeDelay).not.toHaveBeenCalled();

    // Гонка `delayed → failed`: `changeDelay` бросает ошибку, `getState` возвращает `'failed'` → удаляем и возвращаем `'ready'`.
    const failedRaceJob = {
      getState: vi.fn().mockResolvedValueOnce('delayed').mockResolvedValueOnce('failed'),
      remove: vi.fn(async () => undefined),
      delay: 120_000,
      attemptsMade: 0,
      changeDelay: vi.fn(async () => {
        throw new Error('JobNotInState');
      }),
    };
    expect(
      await prepareJobIdForEnqueue({ getJob: vi.fn(async () => failedRaceJob) }, 'j-failed-race', {
        shortenDelayMs: 5_000,
      }),
    ).toBe('ready');
    expect(failedRaceJob.remove).toHaveBeenCalledOnce();
  });
});
