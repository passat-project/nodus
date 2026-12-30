import { describe, expect, it, vi } from 'vitest';

import { isSnapshotDayOff } from './work-calendar-reader.port.js';
import { WorkCalendarReaderProvider } from './work-calendar-reader.provider.js';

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

describe('WorkCalendarReaderProvider & isSnapshotDayOff (#2061)', () => {
  it('собирает снимок и кэширует его в рамках одной транзакции (0 N+1)', async () => {
    const findAll = vi
      .fn()
      .mockResolvedValue([
        row('2000-01-01', 'holiday', { name: 'Новый год', recurring: true }),
        row('2026-04-20', 'holiday', { name: 'Перенос', transferDate: '2026-04-25' }),
        row('2026-04-25', 'workday', { name: 'Перенос', transferDate: '2026-04-20' }),
      ]);
    const tx = {
      featureFlag: { findUnique: vi.fn().mockResolvedValue({ enabled: true }) },
    };
    const provider = new WorkCalendarReaderProvider({ findAll } as never);

    const [s1, s2] = await Promise.all([
      provider.snapshot(tx as never),
      provider.snapshot(tx as never),
    ]);
    expect(s1).toBe(s2);
    expect(findAll).toHaveBeenCalledTimes(1);

    expect(isSnapshotDayOff('2026-01-01', s1)).toBe(true);
    expect(isSnapshotDayOff('2027-01-01', s1)).toBe(true);
    expect(isSnapshotDayOff('2026-04-20', s1)).toBe(true);
    expect(isSnapshotDayOff('2026-04-25', s1)).toBe(false);
    expect(isSnapshotDayOff('2026-04-26', s1)).toBe(true);
    expect(isSnapshotDayOff('2026-04-22', s1)).toBe(false);
  });

  it('возвращает пустой снимок (fallback сб/вс) при выключенном фичефлаге calendar (I10)', async () => {
    const findAll = vi.fn();
    const flags = { isEnabled: vi.fn().mockResolvedValue(false) };
    const provider = new WorkCalendarReaderProvider({ findAll } as never, flags as never);

    const snap = await provider.snapshot();
    expect(findAll).not.toHaveBeenCalled();
    expect(isSnapshotDayOff('2026-01-01', snap)).toBe(false); // четверг без праздников
    expect(isSnapshotDayOff('2026-04-25', snap)).toBe(true); // суббота
  });

  it('удаляет отклонённый промис из WeakMap транзакции при ошибке БД', async () => {
    const findAll = vi
      .fn()
      .mockRejectedValueOnce(new Error('savepoint boom'))
      .mockResolvedValueOnce([]);
    const tx = { featureFlag: { findUnique: vi.fn().mockResolvedValue({ enabled: true }) } };
    const provider = new WorkCalendarReaderProvider({ findAll } as never);

    await expect(provider.snapshot(tx as never)).rejects.toThrow('savepoint boom');
    const retry = await provider.snapshot(tx as never);
    expect(retry.specificByDate.size).toBe(0);
    expect(findAll).toHaveBeenCalledTimes(2);
  });
});
