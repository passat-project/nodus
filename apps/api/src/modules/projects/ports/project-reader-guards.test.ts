import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import {
  checkActorManageTaskParticipants,
  guardMembersAllowed,
  guardNodeAllowed,
  guardProjectAttachable,
  guardTaskMembersAllowed,
  guardTaskProjectVisible,
} from './project-reader-guards.js';

/** Тесты политики привлечения внешних участников и проверок доступа проектов (#1794). */
describe('project-reader-guards (#1794)', () => {
  const depsFor = (visibility: 'open' | 'secret', status = 'active') => ({
    projects: {
      findById: vi.fn(async () => ({ id: 'p-1', visibility, status })),
    } as never,
    participants: {
      rowsOfProject: vi.fn(async () => [
        { userId: 'u-manager', source: 'manager' },
        { userId: 'u-member', source: 'member' },
        { userId: 'u-observer', source: 'observer' },
      ]),
    } as never,
    nodes: {
      findById: vi.fn(async (id: string) =>
        id === 'n-ok' ? { id: 'n-ok', projectId: 'p-1' } : null,
      ),
    } as never,
    buildScope: vi.fn(async () => ({
      visibleProjectIds: ['p-1'],
      hiddenProjectIds: [],
    })),
  });

  it('рабочий участник закрытого проекта и project.manage + project.view_secret могут привлекать внешнего сотрудника', async () => {
    const deps = depsFor('secret');
    await expect(
      guardTaskMembersAllowed(deps, { id: 'u-member', permissions: [] }, 'p-1', ['u-outsider']),
    ).resolves.toBeUndefined();
    await expect(
      guardTaskMembersAllowed(
        deps,
        { id: 'u-admin', permissions: [Permission.PROJECT_MANAGE, Permission.PROJECT_VIEW_SECRET] },
        'p-1',
        ['u-outsider'],
      ),
    ).resolves.toBeUndefined();
  });

  it('внешний гость, наблюдатель и админ без project.view_secret не могут привлекать людей вне проекта (403)', async () => {
    const deps = depsFor('secret');
    await expect(
      guardTaskMembersAllowed(deps, { id: 'u-guest', permissions: [] }, 'p-1', ['u-outsider']),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      guardTaskMembersAllowed(deps, { id: 'u-observer', permissions: [] }, 'p-1', ['u-outsider']),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      guardTaskMembersAllowed(
        deps,
        { id: 'u-admin-no-secret', permissions: [Permission.PROJECT_MANAGE] },
        'p-1',
        ['u-outsider'],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('внешний гость может передать задачу обратно участнику закрытого проекта', async () => {
    const deps = depsFor('secret');
    await expect(
      guardTaskMembersAllowed(deps, { id: 'u-guest', permissions: [] }, 'p-1', ['u-member']),
    ).resolves.toBeUndefined();
  });

  it('checkActorManageTaskParticipants: true для участников, открытых проектов и полного надзора; false для гостя, наблюдателя и админа без project.view_secret', async () => {
    const deps = depsFor('secret');
    await expect(
      checkActorManageTaskParticipants(deps, { id: 'u-member', permissions: [] }, 'p-1'),
    ).resolves.toBe(true);
    await expect(
      checkActorManageTaskParticipants(
        deps,
        { id: 'u-admin', permissions: [Permission.PROJECT_MANAGE, Permission.PROJECT_VIEW_SECRET] },
        'p-1',
      ),
    ).resolves.toBe(true);
    await expect(
      checkActorManageTaskParticipants(
        deps,
        { id: 'u-admin-no-secret', permissions: [Permission.PROJECT_MANAGE] },
        'p-1',
      ),
    ).resolves.toBe(false);
    await expect(
      checkActorManageTaskParticipants(deps, { id: 'u-guest', permissions: [] }, 'p-1'),
    ).resolves.toBe(false);
    await expect(
      checkActorManageTaskParticipants(deps, { id: 'u-observer', permissions: [] }, 'p-1'),
    ).resolves.toBe(false);
    await expect(
      checkActorManageTaskParticipants(depsFor('open'), { id: 'u-guest', permissions: [] }, 'p-1'),
    ).resolves.toBe(true);
  });

  it('guardTaskProjectVisible, guardProjectAttachable, guardMembersAllowed и guardNodeAllowed валидируют архив, видимость и состав', async () => {
    const openDeps = depsFor('open');
    await expect(
      guardTaskProjectVisible(openDeps, { id: 'u-1', permissions: [] }, 'p-1'),
    ).resolves.toBeUndefined();
    await expect(
      guardTaskProjectVisible(openDeps, { id: 'u-1', permissions: [] }, 'p-missing'),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const archivedDeps = depsFor('open', 'archived');
    await expect(
      guardTaskProjectVisible(archivedDeps, { id: 'u-1', permissions: [] }, 'p-1'),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(guardProjectAttachable(archivedDeps, 'p-1')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    await expect(guardProjectAttachable(openDeps, 'p-1')).resolves.toBeUndefined();
    await expect(
      guardProjectAttachable({ projects: { findById: vi.fn(async () => null) } as never }, 'p-x'),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const secretDeps = depsFor('secret');
    await expect(guardMembersAllowed(secretDeps, 'p-1', ['u-member'])).resolves.toBeUndefined();
    await expect(guardMembersAllowed(secretDeps, 'p-1', ['u-outsider'])).rejects.toMatchObject({
      code: ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
    });
    await expect(guardMembersAllowed(openDeps, 'p-1', ['u-outsider'])).resolves.toBeUndefined();
    await expect(guardMembersAllowed(archivedDeps, 'p-1', ['u-member'])).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    await expect(guardNodeAllowed(openDeps, 'p-1', 'n-ok')).resolves.toBeUndefined();
    await expect(guardNodeAllowed(openDeps, 'p-1', 'n-bad')).rejects.toMatchObject({
      code: ErrorCode.PROJECT_NODE_INVALID,
    });
    await expect(guardNodeAllowed(archivedDeps, 'p-1', 'n-ok')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    await expect(
      guardTaskMembersAllowed(archivedDeps, { id: 'u-member', permissions: [] }, 'p-1', [
        'u-outsider',
      ]),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(
      guardTaskMembersAllowed(openDeps, { id: 'u-guest', permissions: [] }, 'p-1', ['u-outsider']),
    ).resolves.toBeUndefined();
  });
});
