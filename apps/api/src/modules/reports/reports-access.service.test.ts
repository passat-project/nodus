import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import { ReportsAccessService } from './reports-access.service.js';
import type { ReportRecord } from './reports.repository.js';

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000b2';
const USER_ADMIN = '00000000-0000-4000-8000-0000000000ad';
const ROLE_GIP = '00000000-0000-4000-8000-0000000000r1';
const DEPT_DESIGN = '00000000-0000-4000-8000-0000000000d1';
const PROJ_SECRET = '00000000-0000-4000-8000-0000000000p1';

function makeReport(partial: Partial<ReportRecord>): ReportRecord {
  const now = new Date();
  return {
    id: '00000000-0000-4000-8000-000000000001',
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: USER_A,
    title: 'Тестовый отчёт',
    description: '',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: now,
    updatedAt: now,
    shares: [],
    ...partial,
  };
}

function makeService(projectVisibleFor: ReadonlySet<string> = new Set()) {
  const roles = {
    effectiveRoleIds: vi.fn(async (uid: string) => (uid === USER_B ? [ROLE_GIP] : [])),
    effectiveRoles: vi.fn(async () => []),
    effectivePermissions: vi.fn(async () => []),
    holdersOf: vi.fn(async () => []),
  } as unknown as RoleMembershipReader;

  const org = {
    departmentAncestorIds: vi.fn(async (uid: string) => (uid === USER_B ? [DEPT_DESIGN] : [])),
    subordinateIds: vi.fn(async () => []),
    departmentOf: vi.fn(async () => null),
    departmentRefs: vi.fn(async () => []),
    headsOf: vi.fn(async () => new Map()),
    managerChainOf: vi.fn(async () => []),
    managersOf: vi.fn(async () => new Map()),
  } as unknown as OrgStructureReader;

  const projectReader = {
    refsFor: vi.fn(async (actor: { id: string }, ids: string[]) =>
      projectVisibleFor.has(actor.id) ? ids.map((id) => ({ id, name: 'Проект' })) : [],
    ),
    projectTaskRights: vi.fn(async (uid: string) => ({
      supervisor: uid === USER_A,
    })),
  } as unknown as ProjectReader;

  return new ReportsAccessService(roles, org, projectReader);
}

/** Матрица ACL и инвариантов безопасности `ReportsAccessService` (#1466, C6/C8/I8). */
describe('ReportsAccessService (#1466)', () => {
  it('fail-closed: общий отчёт без правил report_shares не виден другому сотруднику (404)', async () => {
    const svc = makeService();
    const report = makeReport({ section: 'shared', ownerId: USER_A, shares: [] });
    const subjectsB = await svc.resolveSubjects({ id: USER_B, permissions: [] });
    const access = await svc.resolveAccess(report, subjectsB);
    expect(access).toEqual({ canView: false, canEdit: false, canShare: false, canDelete: false });
    expect(() => svc.assertCanView(access)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_NOT_FOUND }),
    );
  });

  it('reports.manage_all НЕ открывает чужой личный отчёт (I8)', async () => {
    const svc = makeService();
    const personal = makeReport({ section: 'personal', ownerId: USER_A, shares: [] });
    const subjectsAdmin = await svc.resolveSubjects({
      id: USER_ADMIN,
      permissions: [Permission.REPORTS_MANAGE_ALL, Permission.REPORTS_MANAGE_SHARED],
    });
    const access = await svc.resolveAccess(personal, subjectsAdmin);
    expect(access.canView).toBe(false);
  });

  it('шаринг на edit даёт canEdit, но НЕ даёт canShare и canDelete (C8)', async () => {
    const svc = makeService();
    const personal = makeReport({
      section: 'personal',
      ownerId: USER_A,
      shares: [
        {
          id: 's-1',
          reportId: 'r-1',
          subjectKind: 'department',
          subjectId: DEPT_DESIGN,
          level: 'edit',
          createdAt: new Date(),
        },
      ],
    });
    const subjectsB = await svc.resolveSubjects({ id: USER_B, permissions: [] });
    const access = await svc.resolveAccess(personal, subjectsB);
    expect(access).toEqual({ canView: true, canEdit: true, canShare: false, canDelete: false });
    expect(() => svc.assertCanShare(access)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_FORBIDDEN }),
    );
    expect(() => svc.assertCanDelete(access)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_FORBIDDEN }),
    );
  });

  it('секретный проектный отчёт скрыт даже от держателя reports.manage_all, если проект невидим', async () => {
    const svc = makeService(new Set([USER_A]));
    const projReport = makeReport({
      section: 'project',
      scopeKind: 'project',
      projectId: PROJ_SECRET,
      ownerId: USER_A,
    });
    const subjectsAdmin = await svc.resolveSubjects({
      id: USER_ADMIN,
      permissions: [Permission.REPORTS_MANAGE_ALL],
    });
    const adminAccess = await svc.resolveAccess(projReport, subjectsAdmin);
    expect(adminAccess.canView).toBe(false);

    const subjectsOwner = await svc.resolveSubjects({ id: USER_A, permissions: [] });
    const ownerAccess = await svc.resolveAccess(projReport, subjectsOwner);
    expect(ownerAccess).toEqual({
      canView: true,
      canEdit: true,
      canShare: false,
      canDelete: true,
    });
  });

  it('шаблоны видны всем, но системный шаблон нельзя удалить даже с manage_all', async () => {
    const svc = makeService();
    const sysTpl = makeReport({ section: 'templates', isSystem: true, ownerId: null });
    const subjEmployee = await svc.resolveSubjects({ id: USER_B, permissions: [] });
    expect(await svc.resolveAccess(sysTpl, subjEmployee)).toEqual({
      canView: true,
      canEdit: false,
      canShare: false,
      canDelete: false,
    });

    const subjAdmin = await svc.resolveSubjects({
      id: USER_ADMIN,
      permissions: [Permission.REPORTS_MANAGE_ALL],
    });
    expect(await svc.resolveAccess(sysTpl, subjAdmin)).toEqual({
      canView: true,
      canEdit: true,
      canShare: false,
      canDelete: false,
    });
  });
});
