import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { buildReportListVisibilityWhere } from './reports-visibility.helper.js';
import { ReportsService } from './reports.service.js';
import type { ReportsRepository } from './reports.repository.js';
import type { ReportsAccessService } from './reports-access.service.js';
import type { ReportsMediaService } from './reports-media.service.js';
import type { ReportsQueryService } from './reports-query.service.js';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000011',
  email: 'u@nodus.local',
  displayName: 'Пользователь',
  permissions: [],
};

/** Регрессионные тесты SQL-видимости `GET /reports` и квоты личных отчётов. */
describe('Reports: SQL-видимость списка и лимит личных отчётов', () => {
  it('buildReportListVisibilityWhere формирует SQL-ветви для всех секций и отсекает чужие проекты', () => {
    const subjects = {
      userId: USER.id,
      permissions: [],
      roleIds: new Set(['r-1']),
      departmentIds: new Set(['d-1']),
    };

    const allWhere = buildReportListVisibilityWhere(subjects, {
      visibleProjectIds: ['p-1'],
    });
    expect(Array.isArray(allWhere.OR)).toBe(true);
    expect(allWhere.OR).toHaveLength(4);

    const noProj = buildReportListVisibilityWhere(subjects, {
      section: 'project',
      visibleProjectIds: [],
    });
    expect(noProj).toEqual({ id: { in: [] } });

    const adminShared = buildReportListVisibilityWhere(
      { ...subjects, permissions: [Permission.REPORTS_MANAGE_ALL] },
      { section: 'shared', scopeKind: 'company' },
    );
    expect(adminShared).toEqual({ scopeKind: 'company', section: 'shared' });
  });

  it('ReportsService.create отклоняет создание личного отчёта при достижении квоты 200 (422)', async () => {
    const repo = {
      countPersonalByOwnerLocked: vi.fn().mockResolvedValue(200),
      createReport: vi.fn(),
    } as unknown as ReportsRepository;
    const access = {
      assertCanCreateInSection: vi.fn().mockResolvedValue(undefined),
      resolveSubjects: vi.fn().mockResolvedValue({
        userId: USER.id,
        permissions: [],
        roleIds: new Set(),
        departmentIds: new Set(),
      }),
    } as unknown as ReportsAccessService;
    const media = {
      resolveCloneSource: vi.fn().mockResolvedValue(null),
    } as unknown as ReportsMediaService;
    const txRunner = { run: vi.fn((fn: (tx: unknown) => unknown) => fn({})) };
    const svc = new ReportsService(
      repo,
      access,
      media,
      {} as unknown as ReportsQueryService,
      txRunner as never,
      { emit: vi.fn() } as never,
    );

    await expect(
      svc.create(
        {
          section: 'personal',
          scopeKind: 'company',
          title: 'Отчёт 201',
          description: '',
          icon: 'chart',
          visibleToAll: false,
          copyFromHome: false,
        },
        USER,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, httpStatus: 422 });
    expect(repo.createReport).not.toHaveBeenCalled();
  });
});
