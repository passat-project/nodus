import { describe, expect, it } from 'vitest';

import {
  DEFAULT_REGISTRY_ACCESS,
  EMPTY_REGISTRY_ACCESS_RULE,
  createRegistryBodySchema,
  listRegistryRowsQuerySchema,
  updateRegistryBodySchema,
} from './registry.schemas.js';
import { resolveRegistryViewerAccess } from './registry-access.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const R1 = '00000000-0000-4000-8000-000000000011';
const D1 = '00000000-0000-4000-8000-000000000021';

describe('registry schemas and access (#636)', () => {
  it('валидирует создание и частичное обновление реестра без лишних defaults', () => {
    const created = createRegistryBodySchema.parse({ name: '  Журнал выдач  ' });
    expect(created.name).toBe('Журнал выдач');

    const patch = updateRegistryBodySchema.parse({ name: 'Новое имя' });
    expect(patch).toEqual({ name: 'Новое имя' });
  });

  it('требует scopeKind и scopeId только парой', () => {
    expect(listRegistryRowsQuerySchema.safeParse({ scopeKind: 'project' }).success).toBe(false);
    expect(
      listRegistryRowsQuerySchema.safeParse({ scopeKind: 'project', scopeId: U1 }).success,
    ).toBe(true);
  });

  it('вычисляет CRUD-права по ролям, отделам и сотрудникам', () => {
    const access = {
      view: { mode: 'restricted' as const, roleIds: [R1], departmentIds: [], userIds: [] },
      create: { mode: 'restricted' as const, roleIds: [], departmentIds: [D1], userIds: [] },
      edit: { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] },
      delete: { mode: 'restricted' as const, roleIds: [], departmentIds: [], userIds: [U1] },
    };

    const employee = resolveRegistryViewerAccess(access, {
      userId: U1,
      departmentId: D1,
      roleIds: [R1],
      canManage: false,
    });
    expect(employee).toEqual({
      canView: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canAnnul: false,
      canManage: false,
    });

    const appendOnlyEmployee = resolveRegistryViewerAccess(
      { ...access, annul: { mode: 'restricted', roleIds: [R1], departmentIds: [], userIds: [] } },
      { userId: U1, departmentId: D1, roleIds: [R1], canManage: false },
      { appendOnly: true },
    );
    expect(appendOnlyEmployee.canDelete).toBe(false);
    expect(appendOnlyEmployee.canAnnul).toBe(true);

    const outsider = resolveRegistryViewerAccess(access, {
      userId: U2,
      departmentId: null,
      roleIds: [],
      canManage: false,
    });
    expect(outsider.canView).toBe(false);
    expect(outsider.canEdit).toBe(false);
    expect(outsider.canDelete).toBe(false);
    expect(outsider.canAnnul).toBe(false);

    const manager = resolveRegistryViewerAccess(
      { ...DEFAULT_REGISTRY_ACCESS, view: EMPTY_REGISTRY_ACCESS_RULE },
      { userId: U2, departmentId: null, roleIds: [], canManage: true },
    );
    expect(manager).toEqual({
      canView: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canAnnul: true,
      canManage: true,
    });
  });
});
