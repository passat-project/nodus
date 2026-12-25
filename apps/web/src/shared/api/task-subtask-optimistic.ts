import type {
  AuthUser,
  TaskBranch,
  TaskBranchNode,
  TaskDetail,
  TaskListItem,
  TaskStage,
} from '@nodus/contracts';

/**
 * Оптимистичные преобразования кэша подзадач для `useCreateTask` (I4, #1892):
 * - на `onMutate` (0 мс на Enter) добавляют временную запись `temp-<uuid>` в
 *   дерево левой панели (`tasksKeys.branchAll()`) и в `TaskDetail.subtasks`;
 * - на `onSuccess` точечно заменяют `temp-<uuid>` реальным объектом сервера
 *   с защитой от дубля (если событие WS прилетело раньше ответа);
 * - на `onError` удаляют ровно свой `temp-<uuid>`, не затрагивая параллельно
 *   созданные соседние подзадачи.
 */

/** Префикс id временной записи (синхронно с `features/tasks/lib/temp-records.ts`). */
export const TEMP_TASK_PREFIX = 'temp-';

/** Временный номер до ответа сервера (UI заменяет его на плейсхолдер `…`). */
export const TEMP_TASK_NUMBER = 0;

/** Признак неподтверждённой сервером временной задачи. */
export function isTempTaskId(id: string): boolean {
  return id.startsWith(TEMP_TASK_PREFIX);
}

/** Начальная стадия новой подзадачи по кэшу каталога (backlog первой, иначе минимальный order). */
export function initialStageFromCache(stages: readonly TaskStage[] | undefined): TaskStage | null {
  if (!stages || stages.length === 0) return null;
  const sorted = [...stages].sort((a, b) => a.order - b.order);
  return sorted.find((stage) => stage.systemState === 'backlog') ?? sorted[0] ?? null;
}

/** Строит временный узел дерева левой панели на время полёта `POST /tasks`. */
export function buildTempBranchNode(
  tempId: string,
  title: string,
  stage: TaskStage | null,
): TaskBranchNode {
  return {
    id: tempId,
    number: TEMP_TASK_NUMBER,
    title,
    hidden: false,
    stageName: stage?.name ?? null,
    stageColor: stage?.color ?? 'neutral',
    systemState: stage?.systemState ?? 'backlog',
    children: [],
  };
}

/** Конвертирует ответ `POST /tasks` (`TaskListItem`) в узел дерева `TaskBranchNode`. */
export function branchNodeFromCreated(created: TaskListItem): TaskBranchNode {
  return {
    id: created.id,
    number: created.number,
    title: created.title,
    hidden: false,
    stageName: created.stage?.name ?? null,
    stageColor: created.stage?.color ?? 'neutral',
    systemState: created.stage?.systemState ?? null,
    children: [],
  };
}

/** Строит временную подзадачу для `TaskDetail.subtasks` с явными дефолтами сервера (I4). */
export function buildTempSubtaskItem(
  tempId: string,
  parent: TaskDetail,
  title: string,
  stage: TaskStage | null,
  me: AuthUser | null,
): TaskListItem {
  const actor = me ? { id: me.id, displayName: me.displayName, avatarUrl: null } : null;
  return {
    id: tempId,
    number: TEMP_TASK_NUMBER,
    title,
    type: parent.type,
    stage: stage ?? parent.stage,
    personalStageId: null,
    customFields: {},
    priority: 'normal',
    deadline: null,
    creator: actor ?? parent.creator,
    assignee: actor,
    participants: [],
    project: null,
    parentId: parent.id,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    updatedAt: new Date().toISOString(),
  };
}

/** Рекурсивно обновляет узел дерева: возвращает исходную ссылку, если изменений не было. */
function mapBranchNode(
  node: TaskBranchNode,
  transform: (current: TaskBranchNode) => TaskBranchNode,
): TaskBranchNode {
  const nextSelf = transform(node);
  if (nextSelf !== node) return nextSelf;
  if (node.children.length === 0) return node;
  let changed = false;
  const nextChildren = node.children.map((child) => {
    const updated = mapBranchNode(child, transform);
    if (updated !== child) changed = true;
    return updated;
  });
  return changed ? { ...node, children: nextChildren } : node;
}

/** Добавляет временную подзадачу в `children` узла `parentId` (без ререндера чужих веток). */
export function appendTempSubtaskToBranch(
  branch: TaskBranch | undefined,
  parentId: string,
  tempNode: TaskBranchNode,
): TaskBranch | undefined {
  if (!branch) return branch;
  const nextRoot = mapBranchNode(branch.root, (node) => {
    if (node.id !== parentId) return node;
    if (node.children.some((child) => child.id === tempNode.id)) return node;
    return { ...node, children: [...node.children, tempNode] };
  });
  return nextRoot === branch.root ? branch : { ...branch, root: nextRoot };
}

/** Заменяет `tempId` реальным узлом в детях `parentId` (upsert: при смытом
 *  промежуточным рефечем `tempId` вставляет `realNode`, при WS-дубле удаляет `tempId`). */
export function replaceTempSubtaskInBranch(
  branch: TaskBranch | undefined,
  parentId: string,
  tempId: string,
  realNode: TaskBranchNode,
): TaskBranch | undefined {
  if (!branch) return branch;
  const nextRoot = mapBranchNode(branch.root, (node) => {
    if (node.id !== parentId) return node;
    const hasTemp = node.children.some((child) => child.id === tempId);
    const alreadyExists = node.children.some((child) => child.id === realNode.id);
    if (!hasTemp) {
      return alreadyExists ? node : { ...node, children: [...node.children, realNode] };
    }
    const nextChildren = alreadyExists
      ? node.children.filter((child) => child.id !== tempId)
      : node.children.map((child) =>
          child.id === tempId ? { ...realNode, children: child.children } : child,
        );
    return { ...node, children: nextChildren };
  });
  return nextRoot === branch.root ? branch : { ...branch, root: nextRoot };
}

/** Точечно удаляет `tempId` из дерева при ошибке мутации, сохраняя остальные узлы. */
export function removeTempSubtaskFromBranch(
  branch: TaskBranch | undefined,
  tempId: string,
): TaskBranch | undefined {
  if (!branch) return branch;
  const nextRoot = mapBranchNode(branch.root, (node) => {
    if (!node.children.some((child) => child.id === tempId)) return node;
    return { ...node, children: node.children.filter((child) => child.id !== tempId) };
  });
  return nextRoot === branch.root ? branch : { ...branch, root: nextRoot };
}

/** Добавляет временную подзадачу в `TaskDetail.subtasks` родительской карточки. */
export function appendTempSubtaskToDetail(
  detail: TaskDetail | undefined,
  tempItem: TaskListItem,
): TaskDetail | undefined {
  if (!detail) return detail;
  if (detail.subtasks.some((item) => item.id === tempItem.id)) return detail;
  return { ...detail, subtasks: [...detail.subtasks, tempItem] };
}

/** Заменяет `tempId` реальной подзадачей в `TaskDetail.subtasks` (upsert без дублей:
 *  если `tempId` был смыт промежуточным рефечем, добавляет `realItem`). */
export function replaceTempSubtaskInDetail(
  detail: TaskDetail | undefined,
  tempId: string,
  realItem: TaskListItem,
): TaskDetail | undefined {
  if (!detail) return detail;
  const hasTemp = detail.subtasks.some((item) => item.id === tempId);
  const alreadyExists = detail.subtasks.some((item) => item.id === realItem.id);
  if (!hasTemp) {
    return alreadyExists ? detail : { ...detail, subtasks: [...detail.subtasks, realItem] };
  }
  const subtasks = alreadyExists
    ? detail.subtasks.filter((item) => item.id !== tempId)
    : detail.subtasks.map((item) => (item.id === tempId ? realItem : item));
  return { ...detail, subtasks };
}

/** Точечно удаляет `tempId` из `TaskDetail.subtasks` при ошибке мутации. */
export function removeTempSubtaskFromDetail(
  detail: TaskDetail | undefined,
  tempId: string,
): TaskDetail | undefined {
  if (!detail) return detail;
  if (!detail.subtasks.some((item) => item.id === tempId)) return detail;
  return { ...detail, subtasks: detail.subtasks.filter((item) => item.id !== tempId) };
}
