import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ABSENCE_SETTINGS, Permission } from '@nodus/contracts';

import { AbsencesRequestsService } from './absences-requests.service.js';

describe('AbsencesRequestsService.list — автосмена раскладки (#1807)', () => {
  it('делает fallback по раскладке в tab=inbox при пустой выдаче', async () => {
    const row = {
      id: '00000000-0000-4000-8000-0000000000a1',
      userId: '00000000-0000-4000-8000-000000000002',
      type: 'vacation',
      status: 'planned',
      startDate: '2026-12-02',
      endDate: '2026-12-05',
      startTime: null,
      endTime: null,
      comment: null,
      substituteId: null,
      createdById: '00000000-0000-4000-8000-000000000002',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      employeeSeenAt: null,
      employeeSeenTier: null,
      reminderSentAt: null,
      dueReminderSentAt: null,
      createdAt: new Date('2026-12-01T09:00:00Z'),
      updatedAt: new Date('2026-12-01T09:00:00Z'),
      employee: {
        id: '00000000-0000-4000-8000-000000000002',
        displayName: 'Анна',
        avatarUrl: null,
        departmentId: null,
        departmentName: null,
      },
    };
    const requestsRepo = {
      findInboxRequests: vi.fn(async (arg: { search?: string }) =>
        arg.search === 'Анна' || arg.search === 'анна' ? [row] : [],
      ),
      findDepartmentPeerAbsences: vi.fn(async () => []),
    };
    const access = {
      scopeOf: vi.fn(async () => ({
        actorId: 'hr',
        all: true,
        subordinateIds: new Set(),
        canApprove: true,
      })),
    };
    const settingsService = { get: vi.fn(async () => DEFAULT_ABSENCE_SETTINGS) };
    const queries = { toDtos: vi.fn(async () => [{ id: row.id }]) };
    const profiles = { findRefs: vi.fn(async () => []) };

    const service = new AbsencesRequestsService(
      requestsRepo as never,
      {} as never,
      queries as never,
      access as never,
      settingsService as never,
      {} as never,
      {} as never,
      profiles as never,
    );

    const res = await service.list(
      { tab: 'inbox', status: 'all', range: 'all', search: 'Fyyf', limit: 20 } as never,
      {
        id: 'hr',
        email: 'hr@nodus.by',
        displayName: 'HR',
        permissions: [Permission.DIRECTORY_READ],
      },
      new Date('2026-12-01T09:00:00Z'),
    );

    expect(requestsRepo.findInboxRequests).toHaveBeenCalledTimes(2);
    expect(requestsRepo.findInboxRequests).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ search: 'Анна' }),
    );
    expect(res.items).toHaveLength(1);
  });
});
