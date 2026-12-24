/* eslint-disable nodus-internal/max-lines-warn -- матрица переходов таймера (#1049): сценарии паузы/продолжения/остановки читаются как одна state machine на общих фабриках */
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import {
  elapsedSecondsOf,
  isRunningTimer,
  segmentSeconds,
  timerMinutesOf,
  TimeService,
} from './time.service.js';

const TX = { tx: true };
const USER = { id: 'bob', displayName: 'Боб', permissions: [] } as unknown as AuthUser;
const ROW = {
  id: 't1',
  number: 7,
  title: 'Задача',
  creatorId: 'alice',
  assigneeId: 'bob',
  participants: [],
};
const TASK_REF = { id: 't1', number: 7, title: 'Задача' };

function setup(entry: Record<string, unknown>) {
  const repo = {
    findById: vi.fn().mockResolvedValue(entry),
    findByIdInTx: vi.fn().mockResolvedValue(entry),
    delete: vi.fn(),
    recalcSpentMinutes: vi.fn().mockResolvedValue({ ...ROW, spentMinutes: 30 }),
    findRunningTimer: vi.fn().mockResolvedValue(null),
    findRunningTimerWithTask: vi.fn().mockResolvedValue(null),
    findRunningTimerWithTaskInTx: vi.fn().mockResolvedValue(null),
    createTimer: vi.fn().mockResolvedValue({ id: 'e3' }),
    closeTimer: vi.fn().mockResolvedValue(true),
    pauseTimer: vi.fn().mockResolvedValue(true),
    resumeTimer: vi.fn().mockResolvedValue(true),
  };
  const eventBus = { emit: vi.fn() };
  const service = new TimeService(
    { run: (fn: (tx: unknown) => unknown) => fn(TX) } as never,
    eventBus as never,
    { visibleRow: vi.fn().mockResolvedValue(ROW) } as never,
    repo as never,
    { numberOf: vi.fn().mockResolvedValue(7) } as never,
    { findRefs: vi.fn().mockResolvedValue([]) } as never,
  );
  return { service, repo, eventBus };
}

/** Открытый таймер Боба на задаче t1 (переопределяется в тестах). */
function openTimer(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    taskId: 't1',
    userId: 'bob',
    method: 'timer',
    minutes: 0,
    startedAt: new Date('2026-11-30T10:00:00Z'),
    endedAt: null,
    pausedAt: null,
    accumulatedSeconds: 0,
    task: TASK_REF,
    ...overrides,
  };
}

describe('TimeService.remove', () => {
  it('removeInTx удаляет запись и пишет отрицательную дельту в журнал (#434)', async () => {
    const { service, repo, eventBus } = setup({
      id: 'e3',
      taskId: 't1',
      userId: 'bob',
      method: 'manual',
      minutes: 20,
      endedAt: new Date(),
    });
    await service.removeInTx(TX as never, 'bob', 'e3');
    expect(repo.delete).toHaveBeenCalledWith(TX, 'e3');
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.TIME_LOGGED,
      expect.objectContaining({ entryId: 'e3', minutes: -20 }),
      expect.anything(),
    );
  });

  it('идущий таймер удалить нельзя (409) — сначала «Стоп»', async () => {
    const { service, repo } = setup({
      id: 'e1',
      taskId: 't1',
      userId: 'bob',
      method: 'timer',
      endedAt: null,
      minutes: 0,
    });
    await expect(service.remove(USER, 'e1')).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('закрытая запись удаляется с пересчётом spentMinutes и событием (delta < 0)', async () => {
    const { service, repo, eventBus } = setup({
      id: 'e2',
      taskId: 't1',
      userId: 'bob',
      method: 'timer',
      endedAt: new Date(),
      minutes: 15,
    });
    await service.remove(USER, 'e2');
    expect(repo.delete).toHaveBeenCalledWith(TX, 'e2');
    expect(repo.recalcSpentMinutes).toHaveBeenCalledWith(TX, 't1');
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.TIME_LOGGED,
      expect.objectContaining({ entryId: 'e2', minutes: -15, spentMinutes: 30 }),
      expect.anything(),
    );
  });
});

describe('isRunningTimer', () => {
  it('идёт только таймер без ended_at', () => {
    expect(isRunningTimer({ method: 'timer', endedAt: null })).toBe(true);
    expect(isRunningTimer({ method: 'timer', endedAt: new Date() })).toBe(false);
    expect(isRunningTimer({ method: 'manual', endedAt: null })).toBe(false);
  });
});

describe('TimeService.start: дата записи по поясу компании', () => {
  it('в 01:30 по Минску пишет сегодняшний день, а не вчерашний UTC', async () => {
    vi.useFakeTimers();
    vi.stubEnv('COMPANY_TIMEZONE', 'Europe/Minsk');
    vi.setSystemTime(new Date('2026-11-12T22:30:00Z')); // 13.11, 01:30 Europe/Minsk
    try {
      const { service, repo } = setup({});
      await service.start(USER, 't1');
      expect(repo.createTimer).toHaveBeenCalledWith(
        TX,
        expect.objectContaining({ date: new Date('2026-11-13T00:00:00Z') }),
      );
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});

describe('математика сегментов таймера (#1049)', () => {
  const startedAt = new Date('2026-11-30T10:00:00Z');

  it('segmentSeconds — floor разницы моментов', () => {
    expect(segmentSeconds(startedAt, new Date('2026-11-30T10:00:00Z'))).toBe(0);
    expect(segmentSeconds(startedAt, new Date('2026-11-30T10:00:59.999Z'))).toBe(59);
    expect(segmentSeconds(startedAt, new Date('2026-11-30T10:01:00Z'))).toBe(60);
  });

  it('elapsedSecondsOf: running — накопленное + текущий сегмент', () => {
    const entry = { startedAt, pausedAt: null, accumulatedSeconds: 300 };
    expect(elapsedSecondsOf(entry, new Date('2026-11-30T10:02:30Z'))).toBe(300 + 150);
  });

  it('elapsedSecondsOf: paused — только накопленное, сегмент заморожен', () => {
    const entry = {
      startedAt,
      pausedAt: new Date('2026-11-30T10:05:00Z'),
      accumulatedSeconds: 300,
    };
    // now далеко за pausedAt — время не тикает.
    expect(elapsedSecondsOf(entry, new Date('2026-11-30T12:00:00Z'))).toBe(300);
  });

  it('timerMinutesOf: честное округление без принудительного минимума', () => {
    const running = { startedAt, pausedAt: null, accumulatedSeconds: 0 };
    // 20 секунд — 0 минут; 31 секунда — 1 минута (round, не ceil).
    expect(timerMinutesOf(running, new Date('2026-11-30T10:00:20Z'))).toBe(0);
    expect(timerMinutesOf(running, new Date('2026-11-30T10:00:31Z'))).toBe(1);
    expect(timerMinutesOf(running, new Date('2026-11-30T10:01:29Z'))).toBe(1);
    expect(timerMinutesOf(running, new Date('2026-11-30T10:01:30Z'))).toBe(2);
  });

  it('timerMinutesOf: потолок 1440 минут на длинных сегментах', () => {
    const running = { startedAt, pausedAt: null, accumulatedSeconds: 0 };
    const week = new Date(startedAt.getTime() + 7 * 24 * 3600 * 1000);
    expect(timerMinutesOf(running, week)).toBe(1440);
  });

  it('timerMinutesOf: потолок 1440 достигается и одним накопленным без сегмента', () => {
    const paused = {
      startedAt,
      pausedAt: new Date('2026-11-30T11:00:00Z'),
      accumulatedSeconds: 90_000, // 25 часов паузными сегментами
    };
    expect(timerMinutesOf(paused, new Date('2026-11-30T12:00:00Z'))).toBe(1440);
  });

  it('timerMinutesOf: у paused не добавляет ничего к накопленному', () => {
    const paused = {
      startedAt,
      pausedAt: new Date('2026-11-30T10:05:00Z'),
      accumulatedSeconds: 90,
    };
    // 90 сек = 1.5 мин → round = 2, сколько бы ни прошло после паузы.
    expect(timerMinutesOf(paused, new Date('2026-12-01T10:00:00Z'))).toBe(2);
  });
});

describe('TimeService.pause (#1049)', () => {
  it('running → paused: сегмент досчитывается в accumulated, событие и DTO paused', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:02:30Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(openTimer());
      const { timer, changed } = await service.pause(USER);
      expect(changed).toBe(true);
      // 150 секунд сегмента ушли в накопленное, paused_at = now, с ABA-сверкой снимка.
      expect(repo.pauseTimer).toHaveBeenCalledWith(
        TX,
        'e1',
        new Date('2026-11-30T10:02:30Z'),
        150,
        {
          startedAt: new Date('2026-11-30T10:00:00Z'),
          accumulatedSeconds: 0,
        },
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        TX,
        TASK_EVENTS.TIMER_PAUSED,
        expect.objectContaining({
          taskId: 't1',
          number: 7,
          audience: ['bob'],
          entryId: 'e1',
          userId: 'bob',
        }),
        expect.objectContaining({ actorId: 'bob', aggregateType: 'task', aggregateId: 't1' }),
      );
      expect(timer).toMatchObject({
        entryId: 'e1',
        state: 'paused',
        accumulatedSeconds: 150,
        elapsedSeconds: 150,
      });
      expect(timer.pausedAt).toBe('2026-11-30T10:02:30.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('повторная пауза в paused — текущее состояние без записи, события и аудита (changed=false)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 300 }),
      );
      const { timer, changed } = await service.pause(USER);
      expect(changed).toBe(false);
      expect(repo.pauseTimer).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
      // Время заморожено накопленным, сколько бы ни прошло после паузы.
      expect(timer).toMatchObject({
        state: 'paused',
        accumulatedSeconds: 300,
        elapsedSeconds: 300,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('без открытого таймера — 409 TASK_TIMER_NOT_RUNNING', async () => {
    const { service, repo } = setup({});
    repo.findRunningTimerWithTaskInTx.mockResolvedValue(null);
    await expect(service.pause(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(repo.pauseTimer).not.toHaveBeenCalled();
  });
  it('доступ к задаче отозван — pause не раскрывает название и не мутирует запись', async () => {
    const { service, repo } = setup({});
    const query = (service as unknown as { query: { visibleRow: ReturnType<typeof vi.fn> } }).query;
    repo.findRunningTimerWithTask.mockResolvedValue(openTimer());
    query.visibleRow.mockRejectedValue(new Error('not visible'));
    await expect(service.pause(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(repo.pauseTimer).not.toHaveBeenCalled();
  });
});

describe('TimeService.resume (#1049)', () => {
  it('paused → running: новый сегмент с now, накопленное сохраняется, событие эмитится', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 300 }),
      );
      const { timer, changed } = await service.resume(USER);
      expect(changed).toBe(true);
      expect(repo.resumeTimer).toHaveBeenCalledWith(TX, 'e1', new Date('2026-11-30T12:30:00Z'), {
        pausedAt: new Date('2026-11-30T10:05:00Z'),
      });
      expect(eventBus.emit).toHaveBeenCalledWith(
        TX,
        TASK_EVENTS.TIMER_RESUMED,
        expect.objectContaining({ taskId: 't1', entryId: 'e1', userId: 'bob', audience: ['bob'] }),
        expect.objectContaining({ actorId: 'bob' }),
      );
      // Свежий сегмент только начался: elapsed = накопленное.
      expect(timer).toMatchObject({
        state: 'running',
        accumulatedSeconds: 300,
        elapsedSeconds: 300,
        pausedAt: null,
      });
      expect(timer.startedAt).toBe('2026-11-30T12:30:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('после продолжения running снова тикает поверх накопленного', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:30:00Z'));
    try {
      const { service, repo } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 300 }),
      );
      await service.resume(USER);
      // Прошло 60 секунд нового сегмента — current считает 300 + 60.
      vi.setSystemTime(new Date('2026-11-30T12:31:00Z'));
      repo.findRunningTimerWithTask.mockResolvedValue(
        openTimer({
          startedAt: new Date('2026-11-30T12:30:00Z'),
          accumulatedSeconds: 300,
        }),
      );
      const current = await service.current(USER);
      expect(current).toMatchObject({ state: 'running', elapsedSeconds: 360 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('повторный resume в running — текущее состояние без записи и события (changed=false)', async () => {
    const { service, repo, eventBus } = setup({});
    repo.findRunningTimerWithTaskInTx.mockResolvedValue(openTimer());
    const { changed } = await service.resume(USER);
    expect(changed).toBe(false);
    expect(repo.resumeTimer).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('без открытого таймера — 409 TASK_TIMER_NOT_RUNNING', async () => {
    const { service, repo } = setup({});
    repo.findRunningTimerWithTaskInTx.mockResolvedValue(null);
    await expect(service.resume(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(repo.resumeTimer).not.toHaveBeenCalled();
  });
});

describe('TimeService.stop с паузой (#1049)', () => {
  it('останавливает running: минуты = round((accumulated + сегмент)/60)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:10:20Z')); // сегмент 620 сек
    try {
      const { service, repo } = setup({});
      repo.findRunningTimer.mockResolvedValue(openTimer({ accumulatedSeconds: 300 }));
      await service.stop(USER);
      // (300 + 620) сек = 15.33 мин → 15
      expect(repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', new Date('2026-11-30T10:10:20Z'), 15);
    } finally {
      vi.useRealTimers();
    }
  });

  it('останавливает paused: минуты только из накопленного, отсчёт не тикает', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z')); // давно после паузы
    try {
      const { service, repo } = setup({});
      repo.findRunningTimer.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 540 }),
      );
      await service.stop(USER);
      // 540 сек = 9 мин ровно; startedAt в прошлом на неделю — не в счёт.
      expect(repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', new Date('2026-12-05T10:00:00Z'), 9);
    } finally {
      vi.useRealTimers();
    }
  });

  it('старт нового таймера закрывает paused-прежний по накопленному и пишет события', async () => {
    vi.useFakeTimers();
    vi.stubEnv('COMPANY_TIMEZONE', 'Europe/Minsk');
    vi.setSystemTime(new Date('2026-11-30T15:00:00Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimer.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T11:00:00Z'), accumulatedSeconds: 1800 }),
      );
      await service.start(USER, 't2');
      // Прежний paused закрыт: 1800 сек = 30 минут, без текущего сегмента.
      expect(repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', new Date('2026-11-30T15:00:00Z'), 30);
      expect(eventBus.emit).toHaveBeenCalledWith(
        TX,
        TASK_EVENTS.TIMER_STOPPED,
        expect.objectContaining({ taskId: 't1', entryId: 'e1' }),
        expect.anything(),
      );
      expect(eventBus.emit).toHaveBeenCalledWith(
        TX,
        TASK_EVENTS.TIMER_STARTED,
        expect.objectContaining({ taskId: 't2' }),
        expect.anything(),
      );
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it('потолок 1440 минут применяется к закрытию paused с гигантским накопленным', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    try {
      const { service, repo } = setup({});
      repo.findRunningTimer.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T11:00:00Z'), accumulatedSeconds: 200_000 }),
      );
      await service.stop(USER);
      expect(repo.closeTimer).toHaveBeenCalledWith(TX, 'e1', expect.any(Date), 1440);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TimeService.current (#1049)', () => {
  it('running: elapsed = accumulated + текущий сегмент на момент ответа', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:03:00Z'));
    try {
      const { service, repo } = setup({});
      repo.findRunningTimerWithTask.mockResolvedValue(openTimer({ accumulatedSeconds: 120 }));
      const timer = await service.current(USER);
      expect(timer).toMatchObject({
        entryId: 'e1',
        state: 'running',
        accumulatedSeconds: 120,
        elapsedSeconds: 120 + 180,
        pausedAt: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('paused: elapsed заморожен накопленным, состояние paused', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T23:00:00Z'));
    try {
      const { service, repo } = setup({});
      repo.findRunningTimerWithTask.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:05:00Z'), accumulatedSeconds: 600 }),
      );
      const timer = await service.current(USER);
      expect(timer).toMatchObject({ state: 'paused', elapsedSeconds: 600 });
      expect(timer?.pausedAt).toBe('2026-11-30T10:05:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Гонка двух клиентов (#1049): pause/resume из плашки и портала', () => {
  it('вторая пауза проиграла гонку updateMany — отдаёт состояние, но без второго события', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:02:30Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(openTimer());
      // Параллельная пауза уже записала состояние между чтением и update.
      repo.pauseTimer.mockResolvedValue(false);
      repo.findByIdInTx.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:02:30Z'), accumulatedSeconds: 150 }),
      );
      const { timer, changed } = await service.pause(USER);
      expect(changed).toBe(false);
      expect(eventBus.emit).not.toHaveBeenCalled();
      expect(timer).toMatchObject({ state: 'paused', accumulatedSeconds: 150 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('пауза проиграла гонку остановке — 409, состояние не выдумывается', async () => {
    const { service, repo, eventBus } = setup({});
    repo.findRunningTimerWithTaskInTx.mockResolvedValue(openTimer());
    repo.pauseTimer.mockResolvedValue(false);
    repo.findByIdInTx.mockResolvedValue(
      openTimer({ endedAt: new Date('2026-11-30T10:02:30Z'), minutes: 2 }),
    );
    await expect(service.pause(USER)).rejects.toMatchObject({
      code: ErrorCode.TASK_TIMER_NOT_RUNNING,
    });
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('второе продолжение проиграло гонку updateMany — таймер уже тикает, без второго события', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:02:40Z'));
    try {
      const { service, repo, eventBus } = setup({});
      repo.findRunningTimerWithTaskInTx.mockResolvedValue(
        openTimer({ pausedAt: new Date('2026-11-30T10:02:00Z'), accumulatedSeconds: 120 }),
      );
      repo.resumeTimer.mockResolvedValue(false);
      repo.findByIdInTx.mockResolvedValue(
        openTimer({
          startedAt: new Date('2026-11-30T10:02:35Z'),
          accumulatedSeconds: 120,
        }),
      );
      const { timer, changed } = await service.resume(USER);
      expect(changed).toBe(false);
      expect(eventBus.emit).not.toHaveBeenCalled();
      expect(timer).toMatchObject({
        state: 'running',
        accumulatedSeconds: 120,
        elapsedSeconds: 125,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
