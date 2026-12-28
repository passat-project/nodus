import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { resolveTaskAccess, TaskProjectRights } from './task-project-rights.js';

const TASK = {
  creatorId: 'u-creator',
  assigneeId: 'u-assignee',
  projectId: 'p-1',
  systemState: 'open',
  confidential: false,
  typeId: 'type-1',
  participants: [],
};

describe('TaskProjectRights (#1961)', () => {
  it('isSecretProjectReadOnly различает открытый проект, наблюдателя/гостя секретного, рабочего участника и project.manage', async () => {
    const projects = {
      projectTaskRights: vi.fn(async () => ({ supervisor: false })),
      visibilityOf: vi.fn(async () => 'secret' as 'open' | 'secret' | null),
      rolesIn: vi.fn(async () => ({ 'p-1': ['observer'] as string[] })),
    };
    const rights = new TaskProjectRights(projects as never);

    expect(await rights.isSecretProjectReadOnly({ id: 'u1', permissions: [] }, null)).toBe(false);
    expect(
      await rights.isSecretProjectReadOnly(
        { id: 'u1', permissions: [Permission.PROJECT_MANAGE] },
        'p-1',
      ),
    ).toBe(false);
    // Наблюдатель секретного проекта — read-only.
    expect(await rights.isSecretProjectReadOnly({ id: 'u1', permissions: [] }, 'p-1')).toBe(true);
    // Рабочий участник секретного проекта — не read-only.
    projects.rolesIn.mockResolvedValueOnce({ 'p-1': ['member'] });
    expect(await rights.isSecretProjectReadOnly({ id: 'u1', permissions: [] }, 'p-1')).toBe(false);
    // Открытый проект — не read-only.
    projects.visibilityOf.mockResolvedValueOnce('open');
    expect(await rights.isSecretProjectReadOnly({ id: 'u1', permissions: [] }, 'p-1')).toBe(false);
  });

  it('accessOptions и resolveTaskAccess лениво подгружают отдел/restricted и блокируют права отдела на read-only секретном проекте', async () => {
    const projects = {
      projectTaskRights: vi.fn(async () => ({ supervisor: false })),
      visibilityOf: vi.fn(async () => 'secret'),
      rolesIn: vi.fn(async () => ({ 'p-1': ['observer'] })),
    };
    const org = { departmentColleagueIds: vi.fn(async () => ['u-dept', 'u-assignee']) };
    const catalog = {
      taskVisibilityScope: vi.fn(async () => ({
        restrictedTypeIds: ['type-restricted'],
        allowedRestrictedTypeIds: [],
      })),
    };
    const rights = new TaskProjectRights(projects as never, org as never, catalog as never);
    const deptActor = { id: 'u-dept', permissions: [Permission.TASK_EDIT_DEPARTMENT] };

    // В секретном проекте наблюдатель не получает canEdit по праву отдела.
    const secretAccess = await resolveTaskAccess(rights, deptActor, new Set(), TASK);
    expect(secretAccess.canEdit).toBe(false);
    expect(org.departmentColleagueIds).toHaveBeenCalledWith('u-dept');
    expect(catalog.taskVisibilityScope).toHaveBeenCalledWith('u-dept');

    // В открытом проекте того же отдела право отдела даёт canEdit = true.
    projects.visibilityOf.mockResolvedValueOnce('open');
    const openAccess = await resolveTaskAccess(rights, deptActor, new Set(), TASK);
    expect(openAccess.canEdit).toBe(true);

    // Ограниченный тип не открывается правом отдела.
    projects.visibilityOf.mockResolvedValueOnce('open');
    const restrictedAccess = await resolveTaskAccess(rights, deptActor, new Set(), {
      ...TASK,
      typeId: 'type-restricted',
    });
    expect(restrictedAccess.canEdit).toBe(false);
  });
});
