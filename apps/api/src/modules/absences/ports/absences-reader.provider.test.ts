import { describe, expect, it, vi } from 'vitest';

import { AbsencesReaderProvider } from './absences-reader.provider.js';

describe('AbsencesReaderProvider (#38 п.13)', () => {
  it('возвращает пустое множество при пустом списке userIds или выключенном фичефлаге', async () => {
    const findWindow = vi.fn();
    const provider = new AbsencesReaderProvider(
      { findWindow } as never,
      { isEnabled: vi.fn(async () => false) } as never,
    );
    expect((await provider.absentUserIdsNow([])).size).toBe(0);
    expect((await provider.absentUserIdsNow(['u-1'])).size).toBe(0);
    expect(findWindow).not.toHaveBeenCalled();
  });

  it('возвращает только подтверждённых отсутствующих на текущую дату (плановые игнорируются)', async () => {
    const now = new Date('2026-12-08T10:00:00.000Z');
    const findWindow = vi.fn(async () => [
      { userId: 'u-1', status: 'confirmed', startDate: '2026-12-01', endDate: '2026-12-10' },
      { userId: 'u-2', status: 'planned', startDate: '2026-12-01', endDate: '2026-12-10' },
      { userId: 'u-3', status: 'confirmed', startDate: '2026-12-08', endDate: null },
    ]);
    const provider = new AbsencesReaderProvider(
      { findWindow } as never,
      { isEnabled: vi.fn(async () => true) } as never,
    );
    const res = await provider.absentUserIdsNow(['u-1', 'u-2', 'u-3'], undefined, now);
    expect([...res].sort()).toEqual(['u-1', 'u-3']);
  });
});
