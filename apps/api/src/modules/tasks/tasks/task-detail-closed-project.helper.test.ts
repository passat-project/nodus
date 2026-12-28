import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, TaskAccess } from '@nodus/contracts';

import { resolveTaskDetailClosedProject } from './task-detail-closed-project.helper.js';

const USER: AuthUser = {
  id: 'u-1',
  email: 'u@nodus.by',
  displayName: 'Сотрудник',
  permissions: [],
};

const BASE_ACCESS: TaskAccess = {
  canEdit: true,
  canEditCustomFields: true,
  canDelegate: true,
  delegateAsObserver: false,
  canDelete: false,
  canManageParticipants: true,
  canLogTime: true,
  canEditChecklist: true,
  canCheck: true,
  canCreateSubtask: true,
  canUploadAttachments: true,
  canDeleteAnyAttachment: false,
};

/** Unit-тесты расчёта контекста закрытого проекта в карточке задачи (#1794). */
describe('resolveTaskDetailClosedProject (#1794)', () => {
  const viewer = {
    id: 'u-1',
    permissions: [],
    subordinateIds: [],
    visibleProjectIds: [],
    hiddenProjectIds: ['p-sec'],
  };

  it('для внешнего участника закрытого проекта сбрасывает canManageParticipants, visibleProjectId и маскирует невидимого родителя', async () => {
    const result = await resolveTaskDetailClosedProject({
      user: USER,
      viewer,
      row: {
        projectId: 'p-sec',
        parentId: 't-parent',
        creatorId: 'u-member',
        assigneeId: 'u-1',
        participants: [],
      },
      access: BASE_ACCESS,
      projectRef: {
        id: 'p-sec',
        name: 'Закрытый',
        code: null,
        color: 'blue',
        visibility: 'secret',
        accessible: false,
      },
      projects: {
        canActorManageTaskParticipants: vi.fn(async () => false),
        usersWithRoles: vi.fn(async () => ['u-member']),
      } as never,
      reads: { isVisible: vi.fn(async () => false) },
    });

    expect(result.access.canManageParticipants).toBe(false);
    expect(result.visibleProjectId).toBeNull();
    expect(result.parentVisible).toBe(false);
    expect(result.externalParticipantIds).toEqual([]);
  });

  it('для участника закрытого проекта вычисляет externalParticipantIds и сохраняет visibleProjectId', async () => {
    const result = await resolveTaskDetailClosedProject({
      user: USER,
      viewer,
      row: {
        projectId: 'p-sec',
        parentId: 't-parent',
        creatorId: 'u-1',
        assigneeId: 'u-ext-1',
        participants: [{ userId: 'u-member' }, { userId: 'u-ext-2' }],
      },
      access: BASE_ACCESS,
      projectRef: {
        id: 'p-sec',
        name: 'Закрытый',
        code: 'HR-1',
        color: 'blue',
        visibility: 'secret',
        accessible: true,
      },
      projects: {
        canActorManageTaskParticipants: vi.fn(async () => true),
        usersWithRoles: vi.fn(async () => ['u-1', 'u-member']),
      } as never,
      reads: { isVisible: vi.fn(async () => true) },
    });

    expect(result.access.canManageParticipants).toBe(true);
    expect(result.visibleProjectId).toBe('p-sec');
    expect(result.parentVisible).toBe(true);
    expect(result.externalParticipantIds).toEqual(['u-ext-1', 'u-ext-2']);
  });
});
