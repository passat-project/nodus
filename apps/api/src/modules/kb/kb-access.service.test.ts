import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import type { KbSpaceAccessRecord } from './kb-access.repository.js';
import { KbAccessService } from './kb-access.service.js';

/**
 * Юнит-тесты матрицы прав `KbAccessService` (#1208):
 * корпоративные правила (роли, отделы с предками, люди, куратор, архив)
 * и проектные базы (секретность не обходится `kb.manage_all`, заморозка архивного проекта).
 */

const baseCorporate = (overrides: Partial<KbSpaceAccessRecord> = {}): KbSpaceAccessRecord => ({
  id: '00000000-0000-4000-8000-000000000101',
  kind: 'corporate',
  projectId: null,
  name: 'Регламенты',
  readMode: 'restricted',
  editMode: 'restricted',
  projectEditMode: 'participants',
  curatorId: '00000000-0000-4000-8000-000000000099',
  isSystem: false,
  createdById: '00000000-0000-4000-8000-000000000098',
  archivedAt: null,
  accessRules: [],
  ...overrides,
});

const baseProjectSpace = (overrides: Partial<KbSpaceAccessRecord> = {}): KbSpaceAccessRecord => ({
  id: '00000000-0000-4000-8000-000000000201',
  kind: 'project',
  projectId: '00000000-0000-4000-8000-000000000301',
  name: 'БЗ проекта',
  readMode: 'all',
  editMode: 'restricted',
  projectEditMode: 'participants',
  curatorId: null,
  isSystem: false,
  createdById: '00000000-0000-4000-8000-000000000098',
  archivedAt: null,
  accessRules: [],
  ...overrides,
});

function createHarness(deps?: {
  roleIds?: string[];
  departmentIds?: string[];
  visibleProjectIds?: string[];
  projectStatus?: string;
  projectVisibility?: 'open' | 'secret';
  projectRoles?: string[];
}) {
  const repo = { findActiveSpacesForAccess: vi.fn().mockResolvedValue([]) };
  const roles = { effectiveRoleIds: vi.fn().mockResolvedValue(deps?.roleIds ?? []) };
  const org = { departmentAncestorIds: vi.fn().mockResolvedValue(deps?.departmentIds ?? []) };
  const projectId = '00000000-0000-4000-8000-000000000301';
  const scope = { visibleProjectIds: deps?.visibleProjectIds ?? [], hiddenProjectIds: [] };
  const projects = {
    viewScopeFor: vi.fn().mockResolvedValue(scope),
    freshViewScopeFor: vi.fn().mockResolvedValue(scope),
    knowledgeStates: vi.fn().mockResolvedValue(
      new Map([
        [
          projectId,
          {
            status: deps?.projectStatus ?? 'active',
            visibility: deps?.projectVisibility ?? 'open',
            name: 'Договор 1',
          },
        ],
      ]),
    ),
    rolesIn: vi.fn().mockResolvedValue({ [projectId]: deps?.projectRoles ?? [] }),
  };

  return {
    service: new KbAccessService(repo as never, roles as never, org as never, projects as never),
    projects,
  };
}

describe('KbAccessService', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000010', permissions: [] as string[] };

  it('разрешает чтение корпоративной БЗ через родительское подразделение (подотделы)', async () => {
    const parentDept = '00000000-0000-4000-8000-000000000501';
    const childDept = '00000000-0000-4000-8000-000000000502';
    const { service } = createHarness({ departmentIds: [childDept, parentDept] });
    const space = baseCorporate({
      accessRules: [{ id: 'r1', subjectKind: 'department', subjectId: parentDept, level: 'read' }],
    });

    const access = await service.resolveSpaceAccess(space, actor);
    expect(access).toEqual({
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'no_edit_access',
    });
  });

  it('даёт право правки и чтения через правило роли', async () => {
    const roleId = '00000000-0000-4000-8000-000000000601';
    const { service } = createHarness({ roleIds: [roleId] });
    const space = baseCorporate({
      accessRules: [{ id: 'r1', subjectKind: 'role', subjectId: roleId, level: 'edit' }],
    });

    const access = await service.resolveSpaceAccess(space, actor);
    expect(access).toEqual({
      canRead: true,
      canEdit: true,
      canManage: false,
      readOnlyReason: null,
    });
  });

  it('скрывает секретный проект даже от держателя kb.manage_all без участия и project.view_secret', async () => {
    const { service } = createHarness({
      visibleProjectIds: [],
      projectVisibility: 'secret',
    });
    const space = baseProjectSpace();
    const kbAdmin = { id: actor.id, permissions: [Permission.KB_MANAGE_ALL] };

    const access = await service.resolveSpaceAccess(space, kbAdmin, { fresh: true });
    expect(access.canRead).toBe(false);
    expect(access.canEdit).toBe(false);
    expect(access.canManage).toBe(false);
  });

  it('замораживает проектную БЗ при архивном проекте и бросает 409 KB_SPACE_READ_ONLY', async () => {
    const { service } = createHarness({
      visibleProjectIds: ['00000000-0000-4000-8000-000000000301'],
      projectStatus: 'archived',
      projectRoles: ['manager'],
    });
    const space = baseProjectSpace();

    const access = await service.resolveSpaceAccess(space, actor, { fresh: true });
    expect(access).toEqual({
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'project_archived',
    });
    expect(() => service.assertSpaceWritable(access)).toThrowError(
      expect.objectContaining({ code: ErrorCode.KB_SPACE_READ_ONLY }),
    );
  });

  it('наблюдатель проекта не может редактировать проектную БЗ, а участник может', async () => {
    const observerHarness = createHarness({
      visibleProjectIds: ['00000000-0000-4000-8000-000000000301'],
      projectRoles: ['observer'],
    });
    const participantHarness = createHarness({
      visibleProjectIds: ['00000000-0000-4000-8000-000000000301'],
      projectRoles: ['participant'],
    });
    const space = baseProjectSpace({ projectEditMode: 'participants' });

    expect((await observerHarness.service.resolveSpaceAccess(space, actor)).canEdit).toBe(false);
    expect((await participantHarness.service.resolveSpaceAccess(space, actor)).canEdit).toBe(true);
  });

  it('canReadPage: черновик виден только редактору или автору, опубликованная — читателю', () => {
    const { service } = createHarness();
    const readerOnly = {
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'no_edit_access' as const,
    };
    const editor = { canRead: true, canEdit: true, canManage: false, readOnlyReason: null };

    expect(
      service.canReadPage({ status: 'published', authorId: 'other' }, readerOnly, actor.id),
    ).toBe(true);
    expect(service.canReadPage({ status: 'draft', authorId: 'other' }, readerOnly, actor.id)).toBe(
      false,
    );
    expect(service.canReadPage({ status: 'draft', authorId: actor.id }, readerOnly, actor.id)).toBe(
      true,
    );
    expect(service.canReadPage({ status: 'draft', authorId: 'other' }, editor, actor.id)).toBe(
      true,
    );
  });

  it('после смены куратора первоначальный создатель без правил доступа теряет доступ к закрытой БЗ', async () => {
    const { service } = createHarness();
    const space = baseCorporate({
      createdById: actor.id,
      curatorId: '00000000-0000-4000-8000-000000000099',
      readMode: 'restricted',
      editMode: 'restricted',
      accessRules: [],
    });

    const access = await service.resolveSpaceAccess(space, actor);
    expect(access).toEqual({
      canRead: false,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'no_edit_access',
    });
  });

  it('системная БЗ (isSystem=true) всегда read-only даже для kb.manage_all и куратора (#1209)', async () => {
    const { service } = createHarness();
    const admin = { id: actor.id, permissions: [Permission.KB_MANAGE_ALL] };
    const space = baseCorporate({
      isSystem: true,
      curatorId: actor.id,
      readMode: 'all',
      editMode: 'all',
    });

    const access = await service.resolveSpaceAccess(space, admin);
    expect(access).toEqual({
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'system_managed',
    });
    expect(() => service.assertSpaceWritable(access)).toThrow(
      expect.objectContaining({ code: ErrorCode.KB_SPACE_READ_ONLY }),
    );
    expect(() => service.assertSpaceManageable(access)).toThrow(
      expect.objectContaining({ code: ErrorCode.KB_SPACE_READ_ONLY }),
    );
  });
});
