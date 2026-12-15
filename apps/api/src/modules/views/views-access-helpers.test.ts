import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, SystemRole, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import {
  assertCanWriteSavedView,
  assertSavedViewForWrite,
  assertSavedViewSystemAdmin,
  assertWorkflowManage,
  canViewSavedViewRow,
  savedViewFrameRole,
  type SavedViewAccessDeps,
} from './saved-views-access.helper.js';
import type { SavedViewRow } from './saved-views.repository.js';

const U_OWNER = '00000000-0000-4000-8000-000000000001';
const U_OTHER = '00000000-0000-4000-8000-000000000002';
const PROJ_1 = '00000000-0000-4000-8000-000000000010';
const REG_1 = '00000000-0000-4000-8000-000000000020';
const TYPE_1 = '00000000-0000-4000-8000-000000000030';

const ownerUser = { id: U_OWNER, permissions: [] } as unknown as AuthUser;
const projManager = {
  id: U_OWNER,
  permissions: [Permission.PROJECT_MANAGE],
} as unknown as AuthUser;
const wfAdmin = { id: U_OWNER, permissions: [Permission.WORKFLOW_MANAGE] } as unknown as AuthUser;

/** Создаёт строку `saved_views` с переопределяемыми полями для тестов доступа. */
function makeRow(overrides: Partial<SavedViewRow> = {}): SavedViewRow {
  return {
    id: '00000000-0000-4000-8000-000000000100',
    name: 'Список',
    entity: 'task',
    level: 'personal',
    scopeKind: 'journal',
    scopeJson: { kind: 'journal' },
    configJson: {},
    ownerId: U_OWNER,
    projectId: null,
    typeId: null,
    registryId: null,
    viewKey: null,
    createdBy: U_OWNER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** Собирает зависимости проверок доступа с настраиваемыми ролями и областью видимости. */
function makeDeps(
  opts: {
    visibleProjects?: string[];
    roles?: string[];
    canReg?: boolean;
    sysRoles?: string[];
    row?: SavedViewRow | null;
  } = {},
): SavedViewAccessDeps {
  return {
    repo: { findById: vi.fn(async () => opts.row ?? null) } as never,
    projects: {
      rolesIn: vi.fn(async () => ({ [PROJ_1]: opts.roles ?? [] })),
      freshViewScopeFor: vi.fn(async () => ({
        visibleProjectIds: opts.visibleProjects ?? [PROJ_1],
      })),
      isProjectTypeActive: vi.fn(async (id: string) => id === TYPE_1),
    } as never,
    catalog: {
      typeById: vi.fn(async (id: string) => (id === TYPE_1 ? { id, archivedAt: null } : null)),
      isTypeVisibleFor: vi.fn(async () => true),
    } as never,
    registries: { canViewRegistry: vi.fn(async () => opts.canReg ?? true) } as never,
    roles: {
      effectiveRoles: vi.fn(async () => (opts.sysRoles ?? []).map((code) => ({ id: code, code }))),
    } as never,
  };
}

describe('saved-views-access.helper: роли и проверки админа (#1319)', () => {
  it('savedViewFrameRole определяет hidden, management, member и visible', async () => {
    expect(await savedViewFrameRole(makeDeps({ visibleProjects: [] }), ownerUser, PROJ_1)).toBe(
      'hidden',
    );
    expect(await savedViewFrameRole(makeDeps({ roles: ['assistant'] }), ownerUser, PROJ_1)).toBe(
      'management',
    );
    expect(await savedViewFrameRole(makeDeps({ roles: [] }), projManager, PROJ_1)).toBe(
      'management',
    );
    expect(await savedViewFrameRole(makeDeps({ roles: ['member'] }), ownerUser, PROJ_1)).toBe(
      'member',
    );
    expect(await savedViewFrameRole(makeDeps({ roles: [] }), ownerUser, PROJ_1)).toBe('visible');
  });

  it('assertSavedViewSystemAdmin и assertWorkflowManage проверяют системную роль и право', async () => {
    await expect(assertSavedViewSystemAdmin(undefined, ownerUser)).rejects.toThrowError(
      DomainException,
    );
    await expect(
      assertSavedViewSystemAdmin(makeDeps({ sysRoles: ['employee'] }).roles, ownerUser),
    ).rejects.toThrowError(DomainException);
    await expect(
      assertSavedViewSystemAdmin(makeDeps({ sysRoles: [SystemRole.ADMIN] }).roles, ownerUser),
    ).resolves.toBeUndefined();

    expect(() => assertWorkflowManage(ownerUser)).toThrowError(DomainException);
    expect(() => assertWorkflowManage(wfAdmin)).not.toThrow();
  });
});

describe('saved-views-access.helper: видимость и запись строк (#1319)', () => {
  it('canViewSavedViewRow проверяет все уровни: company, personal, project, type_default', async () => {
    const deps = makeDeps({ roles: ['member'] });
    expect(
      await canViewSavedViewRow(
        deps,
        ownerUser,
        makeRow({ level: 'company', scopeKind: 'journal' }),
      ),
    ).toBe(true);
    expect(
      await canViewSavedViewRow(deps, ownerUser, makeRow({ level: 'personal', ownerId: U_OTHER })),
    ).toBe(false);
    expect(
      await canViewSavedViewRow(
        deps,
        ownerUser,
        makeRow({ level: 'personal', scopeKind: 'project', projectId: PROJ_1 }),
      ),
    ).toBe(true);
    expect(
      await canViewSavedViewRow(
        deps,
        ownerUser,
        makeRow({ level: 'personal', scopeKind: 'registry', registryId: REG_1 }),
      ),
    ).toBe(true);
    expect(
      await canViewSavedViewRow(
        deps,
        ownerUser,
        makeRow({ level: 'personal', scopeKind: 'type_default' }),
      ),
    ).toBe(false);
    expect(
      await canViewSavedViewRow(deps, ownerUser, makeRow({ level: 'project', projectId: null })),
    ).toBe(false);
    expect(
      await canViewSavedViewRow(deps, wfAdmin, makeRow({ level: 'type_default', typeId: TYPE_1 })),
    ).toBe(true);
    expect(
      await canViewSavedViewRow(
        deps,
        ownerUser,
        makeRow({ level: 'type_default', typeId: 'unknown-type' }),
      ),
    ).toBe(false);
  });

  it('assertCanWriteSavedView и assertSavedViewForWrite блокируют чужие/скрытые рамки без оракула', async () => {
    const deps = makeDeps({ roles: [], sysRoles: [SystemRole.ADMIN] });

    await expect(
      assertCanWriteSavedView(
        deps,
        ownerUser,
        {
          name: 'x',
          entity: 'task',
          scope: { kind: 'journal' },
          filter: [],
          sort: [],
          totals: [],
          columns: [],
          includeColumns: false,
        },
        'company',
      ),
    ).resolves.toBeUndefined();

    await expect(
      assertCanWriteSavedView(
        makeDeps({ canReg: false }),
        ownerUser,
        {
          name: 'x',
          entity: 'task',
          scope: { kind: 'registry', registryId: REG_1 },
          filter: [],
          sort: [],
          totals: [],
          columns: [],
          includeColumns: false,
        },
        'personal',
      ),
    ).rejects.toThrowError(DomainException);

    await expect(
      assertCanWriteSavedView(
        deps,
        ownerUser,
        {
          name: 'x',
          entity: 'task',
          scope: { kind: 'project', projectId: PROJ_1 },
          filter: [],
          sort: [],
          totals: [],
          columns: [],
          includeColumns: false,
        },
        'project',
      ),
    ).rejects.toThrowError(DomainException);

    await expect(assertSavedViewForWrite(deps, ownerUser, 'missing')).rejects.toThrowError(
      DomainException,
    );
    await expect(
      assertSavedViewForWrite(
        makeDeps({ row: makeRow({ level: 'personal', ownerId: U_OTHER }) }),
        ownerUser,
        'id1',
      ),
    ).rejects.toThrowError(DomainException);
    try {
      await assertSavedViewForWrite(
        makeDeps({ row: makeRow({ level: 'project', projectId: PROJ_1 }), roles: [] }),
        ownerUser,
        'id2',
      );
      expect.unreachable('expected forbidden');
    } catch (err) {
      expect((err as DomainException).code).toBe(ErrorCode.FORBIDDEN);
    }
    const okRow = makeRow({ level: 'type_default', typeId: TYPE_1 });
    expect(await assertSavedViewForWrite(makeDeps({ row: okRow }), wfAdmin, 'id3')).toBe(okRow);
  });
});
