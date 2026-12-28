import {
  isFinalState,
  Permission,
  type TaskAccess,
  type WorkflowActorRole,
} from '@nodus/contracts';

/**
 * Права на задачу (мини-спека #37) — чистые функции над ролями актора.
 * Видимость (кто вообще видит задачу) — task-visibility.ts; здесь — что
 * видящий может с ней делать. Сервер — истина (I8), DTO отдаёт `access`.
 */

export interface TaskRoleFacts {
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string; role: string }[];
}

/** Дополнительный контекст расчёта прав действий над видимой задачей (#1961). */
export interface TaskAccessOptions {
  systemState?: string;
  /** Задача относится к подразделению актора (постановщик, ответственный или соисполнитель из отдела актора). */
  inActorDepartment?: boolean;
  /** Конфиденциальная задача не открывается правами отдела (`task.edit_department`/`task.delete_department`). */
  confidential?: boolean;
  /** Тип задачи ограничен (`restricted`) и не разрешён ролью актора — права отдела не действуют (#1961). */
  restrictedForActor?: boolean;
  /** Задача в секретном проекте, где актор — наблюдатель или внешний гость (без рабочей роли проекта) — права отдела не действуют (#1961). */
  secretProjectReadOnly?: boolean;
}

/** Есть ли у пользователя права изменения/удаления задач своего отдела (`task.edit_department`/`task.delete_department`). */
export function hasDepartmentWritePermission(permissions: readonly string[]): boolean {
  return (
    permissions.includes(Permission.TASK_EDIT_DEPARTMENT) ||
    permissions.includes(Permission.TASK_DELETE_DEPARTMENT)
  );
}

/** Собирает полный объект `TaskAccessOptions` по строке задачи и контексту `viewer` (#1961). */
export function buildTaskAccessOptions(
  task: TaskRoleFacts & {
    systemState?: string;
    confidential?: boolean;
    typeId?: string | null;
  },
  viewer?: {
    departmentPeerIds?: readonly string[];
    restrictedTypeIds?: readonly string[];
  },
  secretProjectReadOnly = false,
): TaskAccessOptions {
  const restrictedForActor = Boolean(
    task.typeId && viewer?.restrictedTypeIds?.includes(task.typeId),
  );
  return {
    ...(task.systemState !== undefined ? { systemState: task.systemState } : {}),
    inActorDepartment: isTaskInDepartment(task, viewer?.departmentPeerIds),
    ...(task.confidential !== undefined ? { confidential: task.confidential } : {}),
    restrictedForActor,
    secretProjectReadOnly,
  };
}

/** Проверяет, принадлежит ли задача подразделению актора (постановщик, ответственный
 *  или соисполнитель состоит в `departmentPeerIds`; наблюдатель отдел не раскрывает, #1961). */
export function isTaskInDepartment(
  task: TaskRoleFacts,
  departmentPeerIds?: readonly string[],
): boolean {
  if (!departmentPeerIds || departmentPeerIds.length === 0) return false;
  const peers = new Set(departmentPeerIds);
  if (peers.has(task.creatorId) || peers.has(task.assigneeId)) return true;
  return task.participants.some((p) => p.role === 'coexecutor' && peers.has(p.userId));
}

export function actorRoles(task: TaskRoleFacts, userId: string): Set<WorkflowActorRole> {
  const roles = new Set<WorkflowActorRole>();
  if (task.creatorId === userId) roles.add('creator');
  if (task.assigneeId === userId) roles.add('assignee');
  for (const p of task.participants) {
    if (p.userId === userId && (p.role === 'coexecutor' || p.role === 'observer')) {
      roles.add(p.role);
    }
  }
  return roles;
}

/** Вычисляет «полного владельца» задачи (постановщик с учётом закрытости, `task.manage_any`
 *  или `task.edit_department` в пределах `deptScope`), без ветки исполнителей (#1961). */
function computeTaskOwnership(
  roles: ReadonlySet<WorkflowActorRole>,
  permissions: readonly string[],
  opts?: TaskAccessOptions,
) {
  const isClosed = opts?.systemState ? isFinalState(opts.systemState) : false;
  const manageAny = permissions.includes(Permission.TASK_MANAGE_ANY);
  // Права отдела не обходят конфиденциальность, ограниченный тип (`restricted`) и
  // read-only участие в секретном проекте; правка закрытых задач отдела подчиняется
  // тому же праву `task.creator_edit_closed`, что и у постановщика (#1961).
  const deptScope =
    Boolean(opts?.inActorDepartment) &&
    !opts?.confidential &&
    !opts?.restrictedForActor &&
    !opts?.secretProjectReadOnly;
  const deptEdit =
    deptScope &&
    permissions.includes(Permission.TASK_EDIT_DEPARTMENT) &&
    (!isClosed || permissions.includes(Permission.TASK_CREATOR_EDIT_CLOSED));
  const deptDelete = deptScope && permissions.includes(Permission.TASK_DELETE_DEPARTMENT);
  const isCreator = roles.has('creator');
  // Постановщик (и руководство проекта через TaskProjectRights) правит закрытую
  // задачу только при наличии `task.creator_edit_closed` (#1961).
  const creatorCanEdit =
    isCreator && (!isClosed || permissions.includes(Permission.TASK_CREATOR_EDIT_CLOSED));
  const fullOwner = creatorCanEdit || manageAny || deptEdit;
  return { isClosed, manageAny, deptDelete, isCreator, fullOwner };
}

/** Право управлять раундом сбора отметок задачи (возврат/исключение согласующих, #1961):
 *  доступно полному владельцу задачи либо ответственному активной задачи, но НЕ соисполнителю —
 *  даже если роли соисполнителя выдано право `task.assignee_edit` (защита кворума). */
export function canManageTaskPress(
  roles: ReadonlySet<WorkflowActorRole>,
  permissions: readonly string[],
  opts?: TaskAccessOptions,
): boolean {
  const { isClosed, fullOwner } = computeTaskOwnership(roles, permissions, opts);
  return fullOwner || (!isClosed && roles.has('assignee'));
}

export function taskAccess(
  roles: ReadonlySet<WorkflowActorRole>,
  permissions: readonly string[],
  opts?: TaskAccessOptions,
): TaskAccess {
  const { isClosed, manageAny, deptDelete, isCreator, fullOwner } = computeTaskOwnership(
    roles,
    permissions,
    opts,
  );
  const isAssignee = roles.has('assignee');
  const isCoexecutor = roles.has('coexecutor');

  const activeWorker = !isClosed && (isAssignee || isCoexecutor);
  const worker = isAssignee || isCoexecutor || manageAny;

  // Соисполнитель приравнен к ответственному в рабочих действиях с задачей (#1961):
  // редактирование основных полей (если выдано роли), участников и чек-листа;
  // делегирование (смена главного ответственного) — только у самого ответственного или владельца.
  const assigneeCanEditCore = activeWorker && permissions.includes(Permission.TASK_ASSIGNEE_EDIT);
  const assigneeCanDelegate =
    isAssignee && !isClosed && permissions.includes(Permission.TASK_ASSIGN);
  const assigneeCanManageParticipants =
    activeWorker && permissions.includes(Permission.TASK_ASSIGNEE_PARTICIPANTS);
  const assigneeCanEditChecklist =
    activeWorker && permissions.includes(Permission.TASK_ASSIGNEE_CHECKLIST);

  return {
    canEdit: fullOwner || assigneeCanEditCore,
    canEditCustomFields: fullOwner || activeWorker,
    canDelegate: fullOwner || assigneeCanDelegate,
    delegateAsObserver: isAssignee && !isCreator,
    canManageParticipants: fullOwner || assigneeCanManageParticipants,
    canLogTime: worker,
    canEditChecklist: fullOwner || assigneeCanEditChecklist,
    canCheck: fullOwner || isAssignee || isCoexecutor,
    canCreateSubtask: !isClosed && (fullOwner || isAssignee || isCoexecutor),
    canDelete:
      (isCreator && permissions.includes(Permission.TASK_CREATOR_DELETE)) ||
      manageAny ||
      deptDelete,
    // Руководство проекта получает роль `'creator'` через `TaskProjectRights.supplement` → входит в `fullOwner`.
    canUploadAttachments: !isClosed && (fullOwner || isAssignee || isCoexecutor),
    canDeleteAnyAttachment: !isClosed && (fullOwner || isAssignee),
  };
}

/** Пользователи, у которых задача лежит в «Моём плане»: постановщик,
 *  ответственный, соисполнители (наблюдатели — фильтром «по участию»). */
export function planHolderIds(task: TaskRoleFacts): string[] {
  const ids = new Set([task.creatorId, task.assigneeId]);
  for (const p of task.participants) if (p.role === 'coexecutor') ids.add(p.userId);
  return [...ids];
}

/** Адресаты событий задачи: все участники, включая наблюдателей. */
export function audienceIds(task: TaskRoleFacts, extra: readonly string[] = []): string[] {
  return [
    ...new Set([
      task.creatorId,
      task.assigneeId,
      ...task.participants.map((p) => p.userId),
      ...extra,
    ]),
  ];
}
