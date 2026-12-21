import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AbsenceAccessService } from '../absence-access.service.js';
import { AbsencesRepository } from '../absences.repository.js';
import { AbsencesReaderProvider } from './absences-reader.provider.js';

const access = new AbsenceAccessService({} as never);
const actor = {
  id: 'a',
  email: 'a@example.test',
  displayName: 'A',
  permissions: [Permission.DIRECTORY_READ],
};

describe('AbsencesReaderProvider (#38 п.13)', () => {
  it('возвращает пустое множество при пустом списке userIds или выключенном фичефлаге', async () => {
    const findWindow = vi.fn();
    const provider = new AbsencesReaderProvider(
      { findWindow } as never,
      { isEnabled: vi.fn(async () => false) } as never,
      access,
    );
    expect((await provider.absentUserIdsNow([])).size).toBe(0);
    expect((await provider.absentUserIdsNow(['u-1'])).size).toBe(0);
    expect(await provider.listWindowForUsers(['u-1'], '2026-01-01', '2026-01-02', actor)).toEqual(
      [],
    );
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
      access,
    );
    const res = await provider.absentUserIdsNow(['u-1', 'u-2', 'u-3'], undefined, now);
    expect([...res].sort()).toEqual(['u-1', 'u-3']);
    expect(findWindow).toHaveBeenCalledWith(
      '2026-12-08',
      '2026-12-08',
      { userIds: ['u-1', 'u-2', 'u-3'], status: 'confirmed', activeUsersOnly: true },
      undefined,
    );
  });

  it('absentUserIdsNow без userIds и через AbsencesRepository фильтрует user.status = active (W9-12)', async () => {
    const now = new Date('2026-12-08T10:00:00.000Z');
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'a-1',
        userId: 'u-1',
        type: 'vacation',
        status: 'confirmed',
        startDate: new Date('2026-12-08'),
        endDate: new Date('2026-12-09'),
        startTime: null,
        endTime: null,
        comment: null,
        substituteId: null,
        createdById: null,
        decisionComment: null,
        decidedById: null,
        decidedAt: null,
        employeeSeenAt: null,
        employeeSeenTier: null,
        reminderSentAt: null,
        dueReminderSentAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const provider = new AbsencesReaderProvider(
      new AbsencesRepository({ absence: { findMany } } as never),
      { isEnabled: async () => true } as never,
      access,
    );

    const res = await provider.absentUserIdsNow(undefined, undefined, now);
    expect([...res]).toEqual(['u-1']);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'confirmed',
          user: { status: 'active' },
        }),
      }),
    );
  });
});

it('планировщик читает оформленные интервалы одним запросом и маскирует причину по зрителю', async () => {
  const day = '2026-12-08';
  const findMany = vi.fn().mockResolvedValue([
    {
      userId: 'b',
      type: 'absenteeism',
      comment: 'private',
      status: 'confirmed',
      startDate: new Date(day),
      endDate: new Date(day),
      startTime: '09:00',
      endTime: '11:00',
    },
  ]);
  const provider = new AbsencesReaderProvider(
    new AbsencesRepository({ absence: { findMany } } as never),
    { isEnabled: async () => true } as never,
    access,
  );
  expect(await provider.listWindowForUsers([], day, day, actor)).toEqual([]);
  expect(await provider.listWindowForUsers(['b'], day, day, { ...actor, permissions: [] })).toEqual(
    [],
  );
  expect(findMany).not.toHaveBeenCalled();
  expect(await provider.listWindowForUsers(['b'], day, day, actor)).toEqual([
    {
      userId: 'b',
      type: 'other',
      startDate: day,
      endDate: day,
      startTime: '09:00',
      endTime: '11:00',
    },
  ]);
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ userId: { in: ['b'] }, status: 'confirmed' }),
    }),
  );
  expect(await provider.listWindowForUsers(['b'], day, day, { ...actor, id: 'b' })).toMatchObject([
    { type: 'absenteeism' },
  ]);
});
