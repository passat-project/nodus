import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_EVENTS, ErrorCode, type AuthUser } from '@nodus/contracts';

import { WorkCalendarService } from './work-calendar.service.js';

const ACTOR = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.by',
  displayName: 'Админ',
  roles: [],
  permissions: [],
} as unknown as AuthUser;

describe('WorkCalendarService (#2061)', () => {
  it('читает календарь за год или диапазон и ограничивает слишком длинный диапазон', async () => {
    const repo = {
      listYear: vi
        .fn()
        .mockResolvedValue([{ date: '2026-01-01', kind: 'holiday', name: 'Новый год' }]),
      listRange: vi.fn().mockResolvedValue([]),
      replaceYear: vi.fn(),
    };
    const txRunner = { run: vi.fn() };
    const events = { publish: vi.fn() };
    const service = new WorkCalendarService(repo as never, txRunner as never, events as never);

    const byYear = await service.list({ year: 2026 });
    expect(byYear.days).toHaveLength(1);
    expect(repo.listYear).toHaveBeenCalledWith(2026);

    await service.list({ from: '2026-01-01', to: '2026-12-31' });
    expect(repo.listRange).toHaveBeenCalledWith('2026-01-01', '2026-12-31');

    await expect(service.list({ from: '2020-01-01', to: '2030-01-01' })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('сохраняет год в транзакции с advisory-локом и публикует calendar.work_calendar_changed', async () => {
    const saved = [
      { date: '2026-04-20', kind: 'holiday' as const, name: 'Перенос', transferDate: '2026-04-25' },
      { date: '2026-04-25', kind: 'workday' as const, name: 'Перенос', transferDate: '2026-04-20' },
    ];
    const tx = { $executeRaw: vi.fn().mockResolvedValue(1) };
    const repo = {
      listYear: vi.fn(),
      listRange: vi.fn(),
      replaceYear: vi.fn().mockResolvedValue(saved),
    };
    const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
    const events = { emit: vi.fn().mockResolvedValue(undefined) };
    const service = new WorkCalendarService(repo as never, txRunner as never, events as never);

    const res = await service.replaceYear(ACTOR, 2026, { days: saved });
    expect(res.days).toEqual(saved);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(repo.replaceYear).toHaveBeenCalledWith(tx, 2026, saved, ACTOR.id);
    expect(events.emit).toHaveBeenCalledWith(
      tx,
      CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
      { year: 2026, actorId: ACTOR.id },
      {
        actorId: ACTOR.id,
        aggregateType: 'work_calendar',
      },
    );
  });

  it('отклоняет даты другого года и самоссылку в transferDate', async () => {
    const service = new WorkCalendarService({} as never, {} as never, {} as never);
    await expect(
      service.replaceYear(ACTOR, 2026, {
        days: [{ date: '2027-01-01', kind: 'holiday', name: 'Чужой год' }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    await expect(
      service.replaceYear(ACTOR, 2026, {
        days: [{ date: '2026-04-20', kind: 'holiday', transferDate: '2026-04-20' }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });
});
