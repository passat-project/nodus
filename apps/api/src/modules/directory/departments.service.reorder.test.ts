import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, ErrorCode, type AuthUser } from '@nodus/contracts';

import { DepartmentsService } from './departments.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';

const actor: AuthUser = {
  id: 'admin-1',
  email: 'admin@nodus.by',
  displayName: 'Админ',
  permissions: ['directory.manage'],
};

const PARENT_ID = '11111111-1111-4111-8111-111111111111';
const CHILD_A = '22222222-2222-4222-8222-222222222222';
const CHILD_B = '33333333-3333-4333-8333-333333333333';
const FOREIGN_ID = '44444444-4444-4444-8444-444444444444';

function deptRow(id: string, parentId: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    kind: 'management',
    parentId,
    headId: null,
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
    head: null,
    deputies: [],
    _count: { members: 0 },
    ...overrides,
  };
}

describe('DepartmentsService.reorder и сброс layoutColumn (#1483)', () => {
  const departments = {
    clearHeadBesides: vi.fn().mockResolvedValue([]),
    clearDeputiesBesides: vi.fn().mockResolvedValue([]),
    setDeputies: vi.fn(),
    findAllByKind: vi.fn(),
    findById: vi.fn(),
    findRef: vi.fn(),
    findActiveChildIdsByParent: vi.fn(),
    updateChildrenLayout: vi.fn(),
    lockForUpdate: vi.fn(),
    lockTree: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findParentChain: vi.fn(),
    findSubtreeIds: vi.fn(),
    findSubtreeHeight: vi.fn(),
  };
  const users = {
    findActiveIdsByDepartmentIds: vi.fn(),
    findInvitedIdsByDepartmentIds: vi.fn(),
    findRef: vi.fn(),
  };
  const positions = { findRef: vi.fn() };
  const roles = { permissionsByIds: vi.fn(), lockForUpdate: vi.fn(), lockByCodeForUpdate: vi.fn() };
  const membership = { effectiveRoleIds: vi.fn() };
  const audience = { roleIdsOfDepartments: vi.fn(), departmentUserIds: vi.fn() };
  const tx = { run: vi.fn((cb: (t: string) => unknown) => cb('tx-handle')) };
  const eventBus = { emit: vi.fn() };

  let service: DepartmentsService;

  beforeEach(() => {
    vi.resetAllMocks();
    membership.effectiveRoleIds.mockResolvedValue([]);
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

  it('обновляет порядок и колонки прямых детей под lockTree и эмитит directory.department.reordered', async () => {
    departments.findRef.mockResolvedValue({ id: PARENT_ID, kind: 'management', isActive: true });
    departments.findActiveChildIdsByParent.mockResolvedValue([CHILD_A, CHILD_B]);
    const items = [
      { id: CHILD_B, sortOrder: 0, layoutColumn: 0 },
      { id: CHILD_A, sortOrder: 1, layoutColumn: 1 },
    ];

    await service.reorder({ parentId: PARENT_ID, items }, actor);

    expect(departments.lockTree).toHaveBeenCalledWith('tx-handle');
    expect(departments.updateChildrenLayout).toHaveBeenCalledWith(PARENT_ID, items, 'tx-handle');
    expect(eventBus.emit).toHaveBeenCalledWith(
      'tx-handle',
      DIRECTORY_EVENTS.DEPARTMENT_REORDERED,
      { parentId: PARENT_ID, departmentIds: [CHILD_B, CHILD_A] },
      { actorId: actor.id, aggregateType: 'department', aggregateId: PARENT_ID },
    );
  });

  it('родитель не найден → NOT_FOUND, записи нет', async () => {
    departments.findRef.mockResolvedValue(null);

    await expect(
      service.reorder(
        { parentId: PARENT_ID, items: [{ id: CHILD_A, sortOrder: 0, layoutColumn: 0 }] },
        actor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(departments.updateChildrenLayout).not.toHaveBeenCalled();
  });

  it('архивный или legal родитель → DIRECTORY_REFERENCE_INVALID', async () => {
    departments.findRef.mockResolvedValue({ id: PARENT_ID, kind: 'management', isActive: false });

    await expect(
      service.reorder(
        { parentId: PARENT_ID, items: [{ id: CHILD_A, sortOrder: 0, layoutColumn: 0 }] },
        actor,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.DIRECTORY_REFERENCE_INVALID,
      details: { field: 'parentId', reason: 'inactive' },
    });

    departments.findRef.mockResolvedValue({ id: PARENT_ID, kind: 'legal', isActive: true });
    await expect(
      service.reorder(
        { parentId: PARENT_ID, items: [{ id: CHILD_A, sortOrder: 0, layoutColumn: 0 }] },
        actor,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.DIRECTORY_REFERENCE_INVALID,
      details: { field: 'parentId', reason: 'kind_mismatch' },
    });
  });

  it('чужой id среди items → DIRECTORY_REFERENCE_INVALID, записи и события нет', async () => {
    departments.findRef.mockResolvedValue({ id: PARENT_ID, kind: 'management', isActive: true });
    departments.findActiveChildIdsByParent.mockResolvedValue([CHILD_A]);

    await expect(
      service.reorder(
        {
          parentId: PARENT_ID,
          items: [
            { id: CHILD_A, sortOrder: 0, layoutColumn: 0 },
            { id: FOREIGN_ID, sortOrder: 1, layoutColumn: 0 },
          ],
        },
        actor,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.DIRECTORY_REFERENCE_INVALID,
      details: { field: 'items', reason: 'not_child_of_parent', departmentId: FOREIGN_ID },
    });
    expect(departments.updateChildrenLayout).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('update при смене parentId сбрасывает layoutColumn в null, при переименовании не трогает', async () => {
    const newParent = FOREIGN_ID;
    departments.findById.mockImplementation(async (id: string) =>
      id === CHILD_A ? deptRow(CHILD_A, PARENT_ID, { layoutColumn: 3 }) : deptRow(newParent, null),
    );
    departments.findRef.mockResolvedValue({ id: newParent, kind: 'management', isActive: true });
    departments.findParentChain.mockResolvedValue([newParent]);
    departments.findSubtreeIds.mockResolvedValue([CHILD_A]);
    users.findActiveIdsByDepartmentIds.mockResolvedValue([]);
    departments.update.mockResolvedValue(deptRow(CHILD_A, newParent, { layoutColumn: null }));

    await service.update(CHILD_A, { parentId: newParent }, actor);

    expect(departments.update).toHaveBeenCalledWith(
      CHILD_A,
      { parentId: newParent, layoutColumn: null },
      'tx-handle',
    );

    departments.update.mockClear();
    departments.update.mockResolvedValue(
      deptRow(CHILD_A, PARENT_ID, { name: 'Новое', layoutColumn: 3 }),
    );
    await service.update(CHILD_A, { name: 'Новое' }, actor);
    expect(departments.update).toHaveBeenCalledWith(CHILD_A, { name: 'Новое' }, 'tx-handle');
  });
});
