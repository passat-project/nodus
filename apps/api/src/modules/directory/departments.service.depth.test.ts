import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { DepartmentsService } from './departments.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';

const actor: AuthUser = {
  id: 'admin-1',
  email: 'a@b.by',
  displayName: 'Админ',
  permissions: [],
};

function row(id: string, parentId: string | null) {
  return {
    id,
    name: id,
    kind: 'management',
    parentId,
    headId: null,
    deputyIds: [],
    sortOrder: 0,
    isActive: true,
    head: null,
    deputies: [],
    _count: { members: 0 },
  };
}

/** Регрессионные проверки лимита глубины и нормализации UUID в дереве подразделений (W9-01/W9-02). */
describe('DepartmentsService: лимит глубины и защита от циклов (W9-01/W9-02)', () => {
  const departments = {
    clearHeadBesides: vi.fn().mockResolvedValue([]),
    clearDeputiesBesides: vi.fn().mockResolvedValue([]),
    setDeputies: vi.fn(),
    findById: vi.fn(),
    lockForUpdate: vi.fn(),
    lockTree: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findParentChain: vi.fn(),
    findSubtreeIds: vi.fn(),
    findSubtreeHeight: vi.fn(),
    findRef: vi.fn(),
    countRoots: vi.fn().mockResolvedValue(1),
  };
  const users = {
    findActiveIdsByDepartmentIds: vi.fn(),
    findInvitedIdsByDepartmentIds: vi.fn(),
    findRef: vi.fn(),
  };
  const positions = { findRef: vi.fn() };
  const roles = { permissionsByIds: vi.fn(), lockForUpdate: vi.fn(), lockByCodeForUpdate: vi.fn() };
  const membership = { effectiveRoleIds: vi.fn(), effectivePermissions: vi.fn() };
  const audience = { roleIdsOfDepartments: vi.fn(), departmentUserIds: vi.fn() };
  const tx = { run: vi.fn((cb: (t: string) => unknown) => cb('tx-handle')) };
  const eventBus = { emit: vi.fn() };

  let service: DepartmentsService;

  beforeEach(() => {
    vi.resetAllMocks();
    membership.effectiveRoleIds.mockResolvedValue([]);
    membership.effectivePermissions.mockResolvedValue([]);
    users.findInvitedIdsByDepartmentIds.mockResolvedValue([]);
    audience.roleIdsOfDepartments.mockResolvedValue([]);
    audience.departmentUserIds.mockResolvedValue([]);
    departments.lockForUpdate.mockResolvedValue(true);
    departments.findSubtreeHeight.mockResolvedValue(1);
    const guard = new RoleAssignmentGuard(roles as never, membership as never);
    const references = new ReferenceGuard(users as never, departments as never, positions as never);
    service = new DepartmentsService(
      departments as never,
      users as never,
      guard,
      references,
      tx as never,
      eventBus as never,
      audience as never,
      { recomputeUsers: vi.fn(), recomputeDepartments: vi.fn() } as never,
    );
  });

  it('W9-02: uppercase самоцикл (PATCH /departments/DEP { parentId: dep }) → CONFLICT', async () => {
    departments.findById.mockResolvedValue(row('dep', null));

    await expect(service.update('DEP', { parentId: 'dep' }, actor)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
    expect(departments.update).not.toHaveBeenCalled();
  });

  it('W9-02: uppercase цикл через предка (PATCH /departments/DEP { parentId: CHILD }) → CONFLICT', async () => {
    departments.findById.mockImplementation(async (id: string) => row(id, null));
    departments.findRef.mockResolvedValue({ id: 'child', kind: 'management', isActive: true });
    departments.findParentChain.mockResolvedValue(['child', 'dep']);

    await expect(service.update('DEP', { parentId: 'CHILD' }, actor)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
    expect(departments.update).not.toHaveBeenCalled();
  });

  it('W9-01: создание на глубине ≥ MAX_DEPARTMENT_DEPTH (16) → CONFLICT max_depth', async () => {
    departments.findById.mockResolvedValue(row('deep-parent', 'anc-1'));
    departments.findRef.mockResolvedValue({
      id: 'deep-parent',
      kind: 'management',
      isActive: true,
    });
    departments.findParentChain.mockResolvedValue(
      Array.from({ length: 16 }, (_, index) => `anc-${index}`),
    );

    await expect(
      service.create(
        {
          name: 'Слишком глубокий отдел',
          kind: 'management',
          parentId: 'deep-parent',
          headId: null,
          deputyIds: [],
          sortOrder: 0,
        },
        actor,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
      details: { reason: 'max_depth', maxDepth: 16 },
    });
    expect(departments.create).not.toHaveBeenCalled();
  });

  it('W9-01: перенос поддерева с превышением MAX_DEPARTMENT_DEPTH → CONFLICT max_depth', async () => {
    departments.findById.mockResolvedValue(row('dep', null));
    departments.findRef.mockResolvedValue({
      id: 'deep-parent',
      kind: 'management',
      isActive: true,
    });
    departments.findParentChain.mockResolvedValue(
      Array.from({ length: 15 }, (_, index) => `anc-${index}`),
    );
    departments.findSubtreeHeight.mockResolvedValue(2);

    await expect(service.update('dep', { parentId: 'deep-parent' }, actor)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
      details: { reason: 'max_depth', maxDepth: 16 },
    });
    expect(departments.update).not.toHaveBeenCalled();
  });
});
