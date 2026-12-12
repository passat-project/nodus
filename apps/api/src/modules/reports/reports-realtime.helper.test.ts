import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import {
  assertCanMoveReportFolder,
  assertPersonalAllShareAllowed,
  buildReportRealtimeRouting,
  deduplicateShareRules,
  expandShareAudience,
} from './reports-realtime.helper.js';
import type { ReportRecord, ReportShareRecord } from './reports.repository.js';

const USER_1: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u1@nodus.local',
  displayName: 'Сотрудник 1',
  permissions: [],
};

const USER_2: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'u2@nodus.local',
  displayName: 'Сотрудник 2',
  permissions: [],
};

const ADMIN: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'admin@nodus.local',
  displayName: 'Администратор',
  permissions: [Permission.REPORTS_MANAGE_ALL],
};

function makeShare(overrides: Partial<ReportShareRecord>): ReportShareRecord {
  return {
    id: 'sh-1',
    reportId: 'rep-1',
    subjectKind: 'user',
    subjectId: USER_2.id,
    level: 'view',
    createdAt: new Date(),
    ...overrides,
  };
}

function makeReport(overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: 'rep-1',
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: USER_1.id,
    title: 'Отчёт',
    description: '',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    shares: [],
    ...overrides,
  };
}

/** Юнит-тесты хелперов realtime-маршрутизации и правил доступа отчётов (#1466). */
describe('reports-realtime.helper (#1466)', () => {
  it('expandShareAudience батчево разворачивает all, role и department', async () => {
    const roles = {
      memberIdsOfRoles: vi.fn().mockResolvedValue(['u-role']),
      holdersOf: vi.fn().mockResolvedValue([{ id: ADMIN.id }]),
    };
    const profiles = {
      listActiveIds: vi.fn().mockResolvedValue(['u-all-1', 'u-all-2']),
      findIdsByDepartments: vi.fn().mockResolvedValue(['u-dept']),
      findIdsByDepartment: vi.fn().mockResolvedValue(['u-dept-single']),
    };

    const allSet = await expandShareAudience([makeShare({ subjectKind: 'all', subjectId: null })], {
      roles: roles as never,
      profiles: profiles as never,
    });
    expect([...allSet]).toEqual(['u-all-1', 'u-all-2']);

    const mixedSet = await expandShareAudience(
      [
        makeShare({ subjectKind: 'user', subjectId: USER_2.id }),
        makeShare({ subjectKind: 'role', subjectId: 'r-1' }),
        makeShare({ subjectKind: 'department', subjectId: 'd-1' }),
      ],
      { roles: roles as never, profiles: profiles as never },
    );
    expect(mixedSet).toEqual(new Set([USER_2.id, 'u-role', 'u-dept']));

    // Fallback на findIdsByDepartment, если findIdsByDepartments отсутствует.
    const fallbackSet = await expandShareAudience(
      [makeShare({ subjectKind: 'department', subjectId: 'd-2' })],
      {
        roles: roles as never,
        profiles: { findIdsByDepartment: profiles.findIdsByDepartment } as never,
      },
    );
    expect(fallbackSet).toEqual(new Set(['u-dept-single']));
  });

  it('buildReportRealtimeRouting делает broadcast только для templates и shared+all, иначе audience + admins', async () => {
    const roles = {
      memberIdsOfRoles: vi.fn().mockResolvedValue([]),
      holdersOf: vi.fn().mockResolvedValue([{ id: ADMIN.id }]),
    };
    const profiles = { findIdsByDepartments: vi.fn().mockResolvedValue([]) };

    expect(
      await buildReportRealtimeRouting(makeReport({ section: 'templates' }), USER_1.id, {
        roles: roles as never,
        profiles: profiles as never,
      }),
    ).toEqual({ realtimeBroadcast: true });

    expect(
      await buildReportRealtimeRouting(
        makeReport({
          section: 'shared',
          shares: [makeShare({ subjectKind: 'all', subjectId: null })],
        }),
        USER_1.id,
        { roles: roles as never, profiles: profiles as never },
      ),
    ).toEqual({ realtimeBroadcast: true });

    const limitedShared = await buildReportRealtimeRouting(
      makeReport({
        section: 'shared',
        shares: [makeShare({ subjectKind: 'user', subjectId: USER_2.id })],
      }),
      USER_1.id,
      { roles: roles as never, profiles: profiles as never },
      { extraUserIds: ['u-extra'] },
    );
    expect(limitedShared.realtimeBroadcast).toBeUndefined();
    expect(new Set(limitedShared.audience)).toEqual(
      new Set([USER_1.id, USER_2.id, ADMIN.id, 'u-extra']),
    );
  });

  it('deduplicateShareRules, assertPersonalAllShareAllowed и assertCanMoveReportFolder защищают инварианты ACL', () => {
    const deduped = deduplicateShareRules([
      { subjectKind: 'user', subjectId: USER_2.id, level: 'view' },
      { subjectKind: 'user', subjectId: USER_2.id, level: 'edit' },
      { subjectKind: 'all', subjectId: null, level: 'view' },
    ]);
    expect(deduped).toEqual([
      { subjectKind: 'user', subjectId: USER_2.id, level: 'edit' },
      { subjectKind: 'all', subjectId: null, level: 'view' },
    ]);

    expect(() =>
      assertPersonalAllShareAllowed('personal', [{ subjectKind: 'all' }], USER_1),
    ).toThrow(expect.objectContaining({ code: ErrorCode.REPORT_FORBIDDEN, httpStatus: 403 }));
    expect(() =>
      assertPersonalAllShareAllowed('personal', [{ subjectKind: 'all' }], ADMIN),
    ).not.toThrow();

    expect(() =>
      assertCanMoveReportFolder(
        makeReport({ section: 'personal', ownerId: USER_1.id }),
        { folderId: null },
        USER_2,
      ),
    ).toThrow(expect.objectContaining({ code: ErrorCode.REPORT_FORBIDDEN, httpStatus: 403 }));
    expect(() =>
      assertCanMoveReportFolder(
        makeReport({ section: 'shared', ownerId: USER_1.id }),
        { folderId: null },
        USER_2,
      ),
    ).toThrow(expect.objectContaining({ code: ErrorCode.REPORT_FORBIDDEN, httpStatus: 403 }));
    expect(() =>
      assertCanMoveReportFolder(
        makeReport({ section: 'shared', ownerId: USER_1.id }),
        { folderId: null },
        ADMIN,
      ),
    ).not.toThrow();
  });
});
