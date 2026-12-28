import { describe, expect, it } from 'vitest';
import { Permission } from '@nodus/contracts';

import {
  actorRoles,
  audienceIds,
  canManageTaskPress,
  isTaskInDepartment,
  planHolderIds,
  taskAccess,
} from './task-access.js';

const task = {
  creatorId: 'c',
  assigneeId: 'a',
  participants: [
    { userId: 'co', role: 'coexecutor' },
    { userId: 'ob', role: 'observer' },
  ],
};

describe('task-access', () => {
  it('роли актора', () => {
    expect([...actorRoles(task, 'c')]).toEqual(['creator']);
    expect([...actorRoles({ ...task, assigneeId: 'c' }, 'c')]).toEqual(['creator', 'assignee']);
    expect([...actorRoles(task, 'ob')]).toEqual(['observer']);
    expect(actorRoles(task, 'stranger').size).toBe(0);
  });

  it('наблюдатель только читает; соисполнитель — кастомные поля, подзадачи, время, чек-лист и файлы (#1961)', () => {
    expect(taskAccess(actorRoles(task, 'ob'), [])).toEqual({
      canEdit: false,
      canEditCustomFields: false,
      canDelegate: false,
      delegateAsObserver: false,
      canManageParticipants: false,
      canLogTime: false,
      canEditChecklist: false,
      canCheck: false,
      canCreateSubtask: false,
      canDelete: false,
      canUploadAttachments: false,
      canDeleteAnyAttachment: false,
    });
    expect(taskAccess(actorRoles(task, 'co'), [])).toMatchObject({
      canEdit: false,
      canEditCustomFields: true,
      canDelegate: false,
      delegateAsObserver: false,
      canManageParticipants: false,
      canLogTime: true,
      canEditChecklist: false,
      canCheck: true,
      canCreateSubtask: true,
      canDelete: false,
      canUploadAttachments: true,
      canDeleteAnyAttachment: false,
    });
    expect(taskAccess(actorRoles(task, 'c'), [], { systemState: 'closed' })).toMatchObject({
      canEdit: false,
      canEditCustomFields: false,
      canUploadAttachments: false,
      canDeleteAnyAttachment: false,
      canCreateSubtask: false,
    });
    expect(
      taskAccess(actorRoles(task, 'c'), [Permission.TASK_CREATOR_EDIT_CLOSED], {
        systemState: 'closed',
      }),
    ).toMatchObject({
      canEdit: true,
      canEditCustomFields: true,
      canDelegate: true,
      canUploadAttachments: false,
      canDeleteAnyAttachment: false,
    });
  });

  it('исполнитель без task.assignee_edit не правит «шапку», но работает с кастомными полями, подзадачами и делегированием (#1961)', () => {
    const base = taskAccess(actorRoles(task, 'a'), [
      Permission.TASK_ASSIGN,
      Permission.TASK_ASSIGNEE_PARTICIPANTS,
      Permission.TASK_ASSIGNEE_CHECKLIST,
    ]);
    expect(base).toEqual({
      canEdit: false,
      canEditCustomFields: true,
      canDelegate: true,
      delegateAsObserver: true,
      canManageParticipants: true,
      canLogTime: true,
      canEditChecklist: true,
      canCheck: true,
      canCreateSubtask: true,
      canDelete: false,
      canUploadAttachments: true,
      canDeleteAnyAttachment: true,
    });
    expect(taskAccess(actorRoles(task, 'a'), [Permission.TASK_ASSIGNEE_EDIT]).canEdit).toBe(true);
    // Соисполнитель приравнен к ответственному в рабочих правах (чек-лист, участники, основные поля при праве),
    // но делегировать смену главного ответственного может только сам ответственный (#1961).
    expect(
      taskAccess(actorRoles(task, 'co'), [
        Permission.TASK_ASSIGN,
        Permission.TASK_ASSIGNEE_PARTICIPANTS,
        Permission.TASK_ASSIGNEE_CHECKLIST,
      ]),
    ).toMatchObject({
      canEdit: false,
      canEditCustomFields: true,
      canDelegate: false,
      canManageParticipants: true,
      canEditChecklist: true,
      canCreateSubtask: true,
    });
    expect(taskAccess(actorRoles(task, 'co'), [Permission.TASK_ASSIGNEE_EDIT]).canEdit).toBe(true);
    // Сам себе постановщик и исполнитель — при смене не становится наблюдателем (он постановщик).
    expect(
      taskAccess(actorRoles({ ...task, assigneeId: 'c' }, 'c'), [Permission.TASK_ASSIGN])
        .delegateAsObserver,
    ).toBe(false);
  });

  it('постановщик удаляет с TASK_CREATOR_DELETE; права отдела работают на неконфиденциальных задачах; manage_any — всё', () => {
    expect(taskAccess(actorRoles(task, 'c'), [])).toMatchObject({
      canEdit: true,
      canDelete: false,
      canLogTime: false,
    });
    expect(taskAccess(actorRoles(task, 'c'), [Permission.TASK_CREATOR_DELETE])).toMatchObject({
      canEdit: true,
      canDelete: true,
    });
    expect(
      taskAccess(new Set(), [Permission.TASK_EDIT_DEPARTMENT, Permission.TASK_DELETE_DEPARTMENT], {
        inActorDepartment: true,
        confidential: false,
      }),
    ).toMatchObject({
      canEdit: true,
      canEditCustomFields: true,
      canDelete: true,
      canManageParticipants: true,
    });
    expect(
      taskAccess(new Set(), [Permission.TASK_EDIT_DEPARTMENT, Permission.TASK_DELETE_DEPARTMENT], {
        inActorDepartment: true,
        confidential: true,
      }),
    ).toMatchObject({
      canEdit: false,
      canDelete: false,
    });
    // Ограниченный тип, read-only закрытый проект и закрытая задача (без creator_edit_closed)
    // не открываются правами отдела (#1961).
    expect(
      taskAccess(new Set(), [Permission.TASK_EDIT_DEPARTMENT, Permission.TASK_DELETE_DEPARTMENT], {
        inActorDepartment: true,
        confidential: false,
        restrictedForActor: true,
      }),
    ).toMatchObject({ canEdit: false, canDelete: false });
    expect(
      taskAccess(new Set(), [Permission.TASK_EDIT_DEPARTMENT, Permission.TASK_DELETE_DEPARTMENT], {
        inActorDepartment: true,
        confidential: false,
        secretProjectReadOnly: true,
      }),
    ).toMatchObject({ canEdit: false, canDelete: false });
    expect(
      taskAccess(new Set(), [Permission.TASK_EDIT_DEPARTMENT], {
        inActorDepartment: true,
        confidential: false,
        systemState: 'closed',
      }).canEdit,
    ).toBe(false);
    expect(
      taskAccess(
        new Set(),
        [Permission.TASK_EDIT_DEPARTMENT, Permission.TASK_CREATOR_EDIT_CLOSED],
        {
          inActorDepartment: true,
          confidential: false,
          systemState: 'closed',
        },
      ).canEdit,
    ).toBe(true);
    const adminAccess = taskAccess(new Set(), [Permission.TASK_MANAGE_ANY]);
    expect({ ...adminAccess, delegateAsObserver: true }).not.toEqual(
      expect.objectContaining({ canEdit: false }),
    );
    expect(adminAccess.canEdit).toBe(true);
    expect(adminAccess.canDelete).toBe(true);
    expect(adminAccess.canCreateSubtask).toBe(true);
    expect(adminAccess.delegateAsObserver).toBe(false);
  });

  it('isTaskInDepartment учитывает постановщика, ответственного и соисполнителя, но не наблюдателя (#1961)', () => {
    expect(isTaskInDepartment(task, ['c'])).toBe(true);
    expect(isTaskInDepartment(task, ['a'])).toBe(true);
    expect(isTaskInDepartment(task, ['co'])).toBe(true);
    expect(isTaskInDepartment(task, ['ob'])).toBe(false);
    expect(isTaskInDepartment(task, [])).toBe(false);
  });

  it('canManageTaskPress: соисполнитель с task.assignee_edit не управляет сбором отметок, ответственный/владелец активной задачи — управляет (#1961)', () => {
    expect(
      canManageTaskPress(new Set(['coexecutor']), [Permission.TASK_ASSIGNEE_EDIT], {
        systemState: 'open',
      }),
    ).toBe(false);
    expect(
      canManageTaskPress(new Set(['assignee']), [], {
        systemState: 'open',
      }),
    ).toBe(true);
    expect(
      canManageTaskPress(new Set(['assignee']), [Permission.TASK_ASSIGNEE_EDIT], {
        systemState: 'closed',
      }),
    ).toBe(false);
    expect(
      canManageTaskPress(new Set(['creator']), [], {
        systemState: 'open',
      }),
    ).toBe(true);
    expect(
      canManageTaskPress(new Set(), [Permission.TASK_EDIT_DEPARTMENT], {
        inActorDepartment: true,
        systemState: 'open',
      }),
    ).toBe(true);
  });

  it('«Мой план» — без наблюдателей; аудитория событий — все', () => {
    expect(planHolderIds(task).sort()).toEqual(['a', 'c', 'co']);
    expect(audienceIds(task, ['gone']).sort()).toEqual(['a', 'c', 'co', 'gone', 'ob']);
  });
});
