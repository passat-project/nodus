import { describe, expect, it, vi } from 'vitest';

import { RECURRING_ANCHOR_YEAR, WorkCalendarRepository } from './work-calendar.repository.js';

/** Создаёт сырую строку `work_calendar_days` для мока Prisma. */
function row(
  iso: string,
  kind: 'holiday' | 'workday',
  opts: { name?: string | null; recurring?: boolean; transferDate?: string | null } = {},
) {
  return {
    date: new Date(`${iso}T00:00:00.000Z`),
    kind,
    name: opts.name ?? null,
    recurring: opts.recurring ?? false,
    transferDate: opts.transferDate ? new Date(`${opts.transferDate}T00:00:00.000Z`) : null,
    shortenedMinutes: null,
  };
}

describe('WorkCalendarRepository (#2061)', () => {
  it('проецирует ежегодные праздники на запрошенный год и перекрывает конкретным исключением года', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        row(`${RECURRING_ANCHOR_YEAR}-01-01`, 'holiday', { name: 'Новый год', recurring: true }),
        row(`${RECURRING_ANCHOR_YEAR}-02-29`, 'holiday', { name: 'Високосный', recurring: true }),
        row('2026-01-01', 'workday', { name: 'Особая смена' }),
        row('2026-04-20', 'holiday', { name: 'Перенос', transferDate: '2026-04-25' }),
      ]);
    const repo = new WorkCalendarRepository({ workCalendarDay: { findMany } } as never);

    const days = await repo.listYear(2026);
    expect(days).toEqual([
      {
        date: '2026-01-01',
        kind: 'workday',
        name: 'Особая смена',
        transferDate: null,
        shortenedMinutes: null,
      },
      {
        date: '2026-04-20',
        kind: 'holiday',
        name: 'Перенос',
        transferDate: '2026-04-25',
        shortenedMinutes: null,
      },
    ]);
  });

  it('listRange проецирует ежегодные праздники на несколько лет и фильтрует строго по границам', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        row(`${RECURRING_ANCHOR_YEAR}-01-01`, 'holiday', { name: 'Новый год', recurring: true }),
        row(`${RECURRING_ANCHOR_YEAR}-12-25`, 'holiday', { name: 'Рождество', recurring: true }),
      ]);
    const repo = new WorkCalendarRepository({ workCalendarDay: { findMany } } as never);

    const days = await repo.listRange('2025-12-20', '2026-01-05');
    expect(days.map((d) => d.date)).toEqual(['2025-12-25', '2026-01-01']);
    expect(days.every((d) => d.recurring === true)).toBe(true);
  });

  it('replaceYear пишет recurring-праздники на опорный год 2000, а переносы на конкретный год', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const createMany = vi.fn().mockResolvedValue({ count: 2 });
    const findMany = vi
      .fn()
      .mockResolvedValue([
        row(`${RECURRING_ANCHOR_YEAR}-01-01`, 'holiday', { name: 'Новый год', recurring: true }),
        row('2026-04-25', 'workday', { name: 'Перенос', transferDate: '2026-04-20' }),
      ]);
    const tx = { workCalendarDay: { deleteMany, createMany, findMany } };
    const repo = new WorkCalendarRepository({} as never);

    const result = await repo.replaceYear(
      tx as never,
      2026,
      [
        { date: '2026-01-01', kind: 'holiday', name: 'Новый год', recurring: true },
        { date: '2026-04-25', kind: 'workday', name: 'Перенос', transferDate: '2026-04-20' },
      ],
      'actor-1',
    );

    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          date: new Date('2000-01-01T00:00:00.000Z'),
          kind: 'holiday',
          recurring: true,
          updatedById: 'actor-1',
        }),
        expect.objectContaining({
          date: new Date('2026-04-25T00:00:00.000Z'),
          kind: 'workday',
          recurring: false,
          transferDate: new Date('2026-04-20T00:00:00.000Z'),
          updatedById: 'actor-1',
        }),
      ],
    });
    expect(result.map((d) => d.date)).toEqual(['2026-01-01', '2026-04-25']);
  });

  it('replaceYear не стирает 2000-02-29 в невисокосном году и сохраняет recurring-праздник при перекрытии конкретным годом', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const findMany = vi.fn().mockResolvedValue([row('2026-01-01', 'workday', { name: 'Смена' })]);
    const tx = { workCalendarDay: { deleteMany, createMany, findMany } };
    const repo = new WorkCalendarRepository({} as never);

    await repo.replaceYear(
      tx as never,
      2026,
      [{ date: '2026-01-01', kind: 'workday', name: 'Смена' }],
      'actor-1',
    );

    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            recurring: true,
            date: {
              notIn: [new Date('2000-02-29T00:00:00.000Z'), new Date('2000-01-01T00:00:00.000Z')],
            },
          },
          {
            recurring: false,
            date: {
              gte: new Date('2026-01-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T00:00:00.000Z'),
            },
          },
        ],
      },
    });
  });
});
