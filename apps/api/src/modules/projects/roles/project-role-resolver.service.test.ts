import { describe, expect, it, vi } from 'vitest';
import type { ProjectTypeRole } from '@nodus/contracts';

import { ProjectRoleResolverService } from './project-role-resolver.service.js';

/**
 * Тесты резолвера именованных ролей типа проекта (#38 п.13, ADR-0065 п.10):
 * переопределение в проекте, живые источники (`user`, `department_head`,
 * `present_in_department` с учётом `absences`), защита секретного проекта и фолбэк на РП.
 */

const PROJ = '00000000-0000-4000-8000-000000000001';
const TYPE = '00000000-0000-4000-8000-000000000002';
const FIELD = '00000000-0000-4000-8000-0000000000f1';
const DEPT = '00000000-0000-4000-8000-0000000000d1';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const HEAD = '00000000-0000-4000-8000-0000000000a2';
const EMP1 = '00000000-0000-4000-8000-0000000000a3';
const EMP2 = '00000000-0000-4000-8000-0000000000a4';
const OBSERVER = '00000000-0000-4000-8000-0000000000a5';

function makeHarness(opts: {
  visibility?: 'open' | 'secret';
  customFields?: Record<string, unknown>;
  role?: ProjectTypeRole;
  participants?: { userId: string; source: string }[];
  activeIds?: string[];
  deptHeadId?: string | null;
  deptMemberIds?: string[];
  absentIds?: string[];
}) {
  const projects = {
    findById: vi.fn(async () => ({
      id: PROJ,
      typeId: TYPE,
      managerId: MANAGER,
      visibility: opts.visibility ?? 'open',
      customFields: opts.customFields ?? {},
    })),
  };
  const projectTypes = {
    findById: vi.fn(async () => ({
      id: TYPE,
      roles: opts.role ? [opts.role] : [],
    })),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => opts.participants ?? [{ userId: MANAGER, source: 'manager' }]),
  };
  const activeSet = new Set(opts.activeIds ?? [MANAGER, HEAD, EMP1, EMP2, OBSERVER]);
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
      ids.filter((id) => activeSet.has(id)),
    ),
    findIdsByDepartment: vi.fn(async () => opts.deptMemberIds ?? [HEAD, EMP1, EMP2]),
  };
  const org = {
    headsOf: vi.fn(
      async () => new Map(opts.deptHeadId === null ? [] : [[DEPT, opts.deptHeadId ?? HEAD]]),
    ),
  };
  const absences = {
    absentUserIdsNow: vi.fn(async () => new Set(opts.absentIds ?? [])),
  };
  const service = new ProjectRoleResolverService(
    projects as never,
    projectTypes as never,
    participants as never,
    profiles as never,
    org as never,
    absences as never,
  );
  return { service, org, absences, profiles };
}

describe('ProjectRoleResolverService (#38 п.13)', () => {
  it('переопределение в атрибуте проекта сильнее живого источника типа', async () => {
    const { service } = makeHarness({
      customFields: { [FIELD]: EMP2 },
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Главспец',
        source: { kind: 'department_head', departmentId: DEPT },
        showInForm: true,
      },
    });
    const res = await service.resolveForProject(PROJ, FIELD);
    expect(res).toEqual({
      userId: EMP2,
      roleName: 'Главспец',
      fallbackToManager: false,
      effectiveUserId: EMP2,
    });
  });

  it('источник department_head подставляет актуального руководителя подразделения', async () => {
    const { service } = makeHarness({
      deptHeadId: HEAD,
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Руководитель группы',
        source: { kind: 'department_head', departmentId: DEPT },
        showInForm: true,
      },
    });
    expect(await service.resolveRoleUserId(PROJ, FIELD)).toBe(HEAD);
  });

  it('источник present_in_department пропускает отсутствующего руководителя и берёт первого присутствующего по алфавиту', async () => {
    const { service } = makeHarness({
      deptHeadId: HEAD,
      deptMemberIds: [EMP1, EMP2],
      absentIds: [HEAD, EMP1],
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Дежурный специалист',
        source: { kind: 'present_in_department', departmentId: DEPT },
        showInForm: true,
      },
    });
    const res = await service.resolveForProject(PROJ, FIELD);
    expect(res.userId).toBe(EMP2);
    expect(res.fallbackToManager).toBe(false);
  });

  it('если все сотрудники подразделения отсутствуют — userId = null и фолбэк на руководителя проекта', async () => {
    const { service } = makeHarness({
      deptHeadId: HEAD,
      deptMemberIds: [HEAD, EMP1],
      absentIds: [HEAD, EMP1],
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Дежурный специалист',
        source: { kind: 'present_in_department', departmentId: DEPT },
        showInForm: true,
      },
    });
    const res = await service.resolveForProject(PROJ, FIELD);
    expect(res.userId).toBeNull();
    expect(res.fallbackToManager).toBe(true);
    expect(res.effectiveUserId).toBe(MANAGER);
  });

  it('в секретном проекте кандидат вне состава или наблюдатель отклоняется без расширения состава', async () => {
    const { service } = makeHarness({
      visibility: 'secret',
      participants: [
        { userId: MANAGER, source: 'manager' },
        { userId: OBSERVER, source: 'observer' },
      ],
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Исполнитель',
        source: { kind: 'user', userId: HEAD },
        showInForm: true,
      },
    });
    const resOutsider = await service.resolveForProject(PROJ, FIELD);
    expect(resOutsider.userId).toBeNull();
    expect(resOutsider.fallbackToManager).toBe(true);
    expect(resOutsider.effectiveUserId).toBe(MANAGER);

    // Наблюдатель в переопределении тоже не допускается к назначению в секретном проекте.
    const { service: svcObserver } = makeHarness({
      visibility: 'secret',
      customFields: { [FIELD]: OBSERVER },
      participants: [
        { userId: MANAGER, source: 'manager' },
        { userId: OBSERVER, source: 'observer' },
      ],
      role: {
        id: 'r1',
        fieldId: FIELD,
        name: 'Исполнитель',
        source: { kind: 'none' },
        showInForm: true,
      },
    });
    const resObserver = await svcObserver.resolveForProject(PROJ, FIELD);
    expect(resObserver.userId).toBeNull();
    expect(resObserver.effectiveUserId).toBe(MANAGER);
  });
});
