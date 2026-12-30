import {
  effectiveTaskCreationForm,
  ErrorCode,
  TASK_EVENTS,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { RegistryFieldChange } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { assertPatchedDatesNotInPast } from './task-create.policy.js';
import type { assertFieldLocks } from './task-field-locks.guard.js';
import type { TaskFieldsRow, TaskFieldsWrite } from './task-fields.writer.js';
import {
  filterActiveTaskAudience,
  filterSecretProjectAudience,
} from './task-project-move.guard.js';
import { buildTaskUpdatedPayload } from './task-updated-payload.helper.js';
import type { TaskFieldsPatch, TasksRepository } from './tasks.repository.js';

/** Вспомогательные функции записи полей задачи и публикации событий обновления (#380, #496). */

/** Проверяет допустимость привязки/переноса относительно родителя под `FOR UPDATE` (W3-08). */
export async function assertValidParentLinkInTx(params: {
  tx: TransactionClient;
  repo: Pick<TasksRepository, 'findPressRecord' | 'isDescendant'>;
  projects: Pick<ProjectReader, 'visibilityOf'>;
  taskId: string;
  beforeConfidential: boolean;
  effectiveParentId: string;
  effectiveProjectId: string | null;
  explicitParentId?: string | null;
}): Promise<void> {
  const { tx, repo, projects, taskId, beforeConfidential, effectiveParentId, effectiveProjectId } =
    params;
  if (typeof repo.findPressRecord === 'function') {
    const parentRow = await repo.findPressRecord(effectiveParentId, tx);
    if (!parentRow || parentRow.deletedAt != null) {
      if (params.explicitParentId) throw DomainException.notFound('Parent task not found');
    } else {
      if (parentRow.confidential && !beforeConfidential) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Cannot attach non-confidential task to a confidential parent',
          { parentId: effectiveParentId },
        );
      }
      if (
        effectiveProjectId !== parentRow.projectId &&
        typeof projects.visibilityOf === 'function'
      ) {
        if (parentRow.projectId) {
          const parentVisibility = await projects.visibilityOf(parentRow.projectId, tx);
          if (parentVisibility !== 'open') {
            throw new DomainException(
              ErrorCode.VALIDATION_FAILED,
              'Subtask of a secret project task must remain in the same project',
              { parentId: effectiveParentId, projectId: effectiveProjectId ?? null },
            );
          }
        }
        // Симметричная защита (#1965): задача из закрытого проекта не может получить родителя
        // из другого проекта или без проекта — иначе её ветка/номер утекут в чужой проект.
        if (effectiveProjectId) {
          const childVisibility = await projects.visibilityOf(effectiveProjectId, tx);
          if (childVisibility !== 'open') {
            throw new DomainException(
              ErrorCode.VALIDATION_FAILED,
              'Secret project task must remain under a parent in the same project',
              { parentId: effectiveParentId, projectId: effectiveProjectId },
            );
          }
        }
      }
    }
  }
  if (params.explicitParentId && (await repo.isDescendant(tx, taskId, params.explicitParentId))) {
    throw new DomainException(ErrorCode.TASK_PARENT_CYCLE, 'Parent is a descendant');
  }
}

/** Копирует базовые поля патча и вычисляет смену срока для сброса флагов уведомлений (#1031). */
export function applyBasicTaskPatchFields(
  data: TaskFieldsPatch,
  beforeDeadline: Date | null,
  patch: TaskFieldsWrite,
  nodeReset: boolean,
): boolean {
  let deadlineChanged = false;
  if (patch.priority !== undefined) data.priority = patch.priority as TaskFieldsPatch['priority'];
  for (const k of ['title', 'description', 'plannedMinutes', 'parentId', 'projectId'] as const) {
    if (patch[k] !== undefined) Object.assign(data, { [k]: patch[k] });
  }
  if (patch.nodeId !== undefined || nodeReset) data.nodeId = nodeReset ? null : patch.nodeId;
  if (patch.deadline !== undefined) {
    const next = patch.deadline ? new Date(patch.deadline) : null;
    // #1031: флаг однократного уведомления перевзводится только реальной
    // сменой срока. PATCH присылает deadline и при «просто сохранил».
    deadlineChanged = (beforeDeadline?.toISOString() ?? null) !== (next?.toISOString() ?? null);
    data.deadline = next;
    if (deadlineChanged) {
      Object.assign(data, { overdueNotifiedAt: null, deadlineSoonNotifiedAt: null });
    }
  }
  return deadlineChanged;
}

/** Проверяет правило `minDate: 'today'` только для фактически изменённых непустых дат (#437). */
export async function assertChangedTaskDatesValid(params: {
  catalog: ProcessCatalogReader;
  typeId: string;
  creationBranchId: string | null;
  deadlineChanged: boolean;
  nextDeadline: Date | null | undefined;
  fieldChanges: readonly RegistryFieldChange[];
}): Promise<void> {
  const { catalog, typeId, creationBranchId, deadlineChanged, nextDeadline, fieldChanges } = params;
  const changedDates: Record<string, CustomFieldValue> = {};
  for (const change of fieldChanges) {
    if (change.to !== null) changedDates[change.fieldId] = change.to as CustomFieldValue;
  }
  if (!((deadlineChanged && nextDeadline) || Object.keys(changedDates).length > 0)) return;
  const type = await catalog.typeById(typeId);
  if (!type) return;
  assertPatchedDatesNotInPast(
    type,
    {
      ...(deadlineChanged && nextDeadline ? { deadline: nextDeadline.toISOString() } : {}),
      ...(Object.keys(changedDates).length > 0 ? { customFields: changedDates } : {}),
    },
    undefined,
    undefined,
    effectiveTaskCreationForm(type, creationBranchId),
  );
}

/** Публикует `task.assigned` (при смене ответственного) и `task.updated` со всей аудиторией (#496, #632). */
export async function emitTaskFieldWriteEvents(params: {
  tx: TransactionClient;
  repo: TasksRepository;
  projects: ProjectReader;
  eventBus: EventBus;
  actorId: string;
  row: TaskFieldsRow;
  before: Awaited<ReturnType<TasksRepository['findWithParticipants']>>;
  after: Awaited<ReturnType<TasksRepository['findWithParticipants']>>;
  patch: TaskFieldsWrite;
  fields: readonly string[];
  fieldChanges: readonly RegistryFieldChange[];
  deadlineChanged: boolean;
  projectChanged: boolean;
  nodeReset: boolean;
  reassigned: boolean;
  /** При делегировании прежний ответственный автоматически добавлен в наблюдатели (#1961). */
  delegatedObserverAdded?: boolean;
  foreignWrite?: boolean;
  formulaWrite?: boolean;
  formulaDepth?: number;
  lockResult: ReturnType<typeof assertFieldLocks> | null;
  lockReason?: string;
  /** Целевое системное состояние стадии при вызове из окна перехода (#2038). */
  effectiveSystemState?: string;
}): Promise<void> {
  const {
    tx,
    repo,
    projects,
    eventBus,
    actorId,
    row,
    before,
    after,
    patch,
    fields,
    fieldChanges,
    deadlineChanged,
    projectChanged,
    nodeReset,
    reassigned,
    delegatedObserverAdded,
    foreignWrite,
    formulaWrite,
    formulaDepth,
    lockResult,
    lockReason,
    effectiveSystemState,
  } = params;
  // Актёр правки — в аудитории СВОЕЙ записи (#632); для закрытого проекта
  // аудитория активной задачи отбирается через filterActiveTaskAudience (#1794, #2038).
  const audience = await filterActiveTaskAudience(
    projects,
    effectiveSystemState ? { ...after, systemState: effectiveSystemState } : after,
    audienceIds(after, foreignWrite ? [row.assigneeId] : [row.assigneeId, actorId]),
    tx,
    foreignWrite ? [] : [actorId],
  );
  const base = { taskId: row.id, number: row.number, audience };
  const meta = { actorId, aggregateType: 'task', aggregateId: row.id };
  if (reassigned) {
    await eventBus.emit(
      tx,
      TASK_EVENTS.ASSIGNED,
      {
        ...base,
        title: after.title,
        projectId: after.projectId ?? null,
        assigneeId: after.assigneeId,
        previousAssigneeId: row.assigneeId,
      },
      meta,
    );
  }
  if (delegatedObserverAdded) {
    await eventBus.emit(
      tx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        ...base,
        title: after.title,
        projectId: after.projectId ?? null,
        added: [{ userId: actorId, role: 'observer' as const }],
        removed: [],
        silent: true,
      },
      meta,
    );
  }
  const changedKeys = fieldChanges.map((change) => `cf.${change.fieldId}`);
  const eventFields = [...fields, ...changedKeys, ...(lockResult ? ['locks'] : [])];
  const onlyNodeMove = eventFields.length > 0 && eventFields.every((f) => f === 'nodeId');
  // Чистый перенос папки в закрытом проекте уходит только участникам проекта; при совмещённой
  // правке `nodeId`/`previousNodeId` остаются для бэкенд-подписчиков и режутся в WS-шлюзе (#1794).
  const updatedBase = onlyNodeMove
    ? {
        ...base,
        audience: await filterSecretProjectAudience(projects, after.projectId, audience, tx),
      }
    : base;
  const parentChanged = row.parentId !== after.parentId;
  const readParent = (pid: string | null) =>
    parentChanged && pid && typeof repo.parentAudienceIds === 'function'
      ? repo.parentAudienceIds(tx, pid)
      : Promise.resolve<string[]>([]);
  const [parentAudience, previousParentAudience] = await Promise.all([
    readParent(after.parentId),
    readParent(row.parentId),
  ]);
  const payload = buildTaskUpdatedPayload({
    base: updatedBase,
    row,
    before,
    after,
    patch,
    eventFields,
    fieldChanges,
    deadlineChanged,
    projectChanged,
    nodeReset,
    formulaWrite,
    formulaDepth,
    lockResult,
    lockReason,
  });
  if (parentAudience.length > 0) payload.parentAudience = parentAudience;
  if (previousParentAudience.length > 0) payload.previousParentAudience = previousParentAudience;
  await eventBus.emit(tx, TASK_EVENTS.UPDATED, payload, meta);
}
