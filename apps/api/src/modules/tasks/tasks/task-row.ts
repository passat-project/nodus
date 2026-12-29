import type { Prisma } from '../../../generated/prisma/client.js';

/** Полное включение строки задачи для карточки и мутаций (`findById`). */
export function taskListInclude(_viewerId?: string) {
  void _viewerId;
  return {
    participants: { orderBy: { createdAt: 'asc' } },
    actionHolders: { select: { userId: true }, orderBy: { createdAt: 'asc' } },
    parent: { select: { number: true, title: true, stageId: true, deletedAt: true } },
    _count: {
      select: {
        attachments: { where: { detachedAt: null, scope: 'card' } },
      },
    },
  } satisfies Prisma.TaskInclude;
}

/**
 * Облегчённая выборка строки задачи для списков/канбана/подзадач (#1431):
 * исключает тяжёлые поля карточки (`description`, `origin`, `fieldLocks`),
 * которые не участвуют в `TaskListItem` и `TaskDtoMapper.toListItem`.
 */
export function taskListSelect(_viewerId?: string) {
  void _viewerId;
  return {
    id: true,
    number: true,
    title: true,
    typeId: true,
    workflowId: true,
    stageId: true,
    systemState: true,
    stateChangedAt: true,
    stageOrder: true,
    priority: true,
    deadline: true,
    plannedMinutes: true,
    acceptRequired: true,
    creatorId: true,
    assigneeId: true,
    parentId: true,
    projectId: true,
    nodeId: true,
    source: true,
    sourceId: true,
    spentMinutes: true,
    checklistDone: true,
    checklistTotal: true,
    commentsCount: true,
    customFields: true,
    confidential: true,
    externalRef: true,
    completedAt: true,
    resultIssuedAt: true,
    overdueNotifiedAt: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
    participants: { orderBy: { createdAt: 'asc' } },
    actionHolders: { select: { userId: true }, orderBy: { createdAt: 'asc' } },
    parent: { select: { number: true, title: true, stageId: true, deletedAt: true } },
    _count: {
      select: {
        attachments: { where: { detachedAt: null, scope: 'card' } },
      },
    },
  } satisfies Prisma.TaskSelect;
}

export type TaskListRow = Prisma.TaskGetPayload<{ select: ReturnType<typeof taskListSelect> }>;
export type TaskDetailRow = Prisma.TaskGetPayload<{ include: ReturnType<typeof taskListInclude> }>;
