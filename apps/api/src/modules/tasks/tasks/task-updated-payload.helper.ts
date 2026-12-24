import { CUSTOM_FIELD_LIMITS, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { RegistryFieldChange } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { filterActiveTaskAudience } from './task-project-move.guard.js';
import type { TaskFieldsRow, TaskFieldsWrite } from './task-fields.writer.js';
import type { TasksRepository } from './tasks.repository.js';

/** Обрезает длинный текст в `customFieldChanges` под лимит события (Р12). */
function eventSafeChange(change: RegistryFieldChange): RegistryFieldChange {
  const clip = (value: RegistryFieldChange['from']): RegistryFieldChange['from'] =>
    typeof value === 'string' && value.length > CUSTOM_FIELD_LIMITS.eventText
      ? value.slice(0, CUSTOM_FIELD_LIMITS.eventText)
      : value;
  return { fieldId: change.fieldId, from: clip(change.from), to: clip(change.to) };
}

/**
 * Собирает payload доменного события `task.updated` из состояния до/после правки
 * (вынесено из `TaskFieldsWriter` для соблюдения порога I5 ≤ 300 строк).
 */
export function buildTaskUpdatedPayload(args: {
  base: { taskId: string; number: number; audience: string[] };
  row: TaskFieldsRow;
  before: { title: string; priority: string; deadline: Date | null };
  after: {
    title: string;
    priority: string;
    deadline: Date | null;
    creatorId: string;
    assigneeId: string;
    projectId: string | null;
    nodeId: string | null;
    parentId: string | null;
    participants: readonly { userId: string; role: string }[];
  };
  patch: TaskFieldsWrite;
  eventFields: string[];
  fieldChanges: readonly RegistryFieldChange[];
  deadlineChanged: boolean;
  projectChanged: boolean;
  nodeReset: boolean;
  formulaWrite?: boolean;
  formulaDepth?: number;
  lockResult?: { changed: unknown } | null;
  lockReason?: string;
}): Record<string, unknown> {
  const {
    base,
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
  } = args;
  return {
    ...base,
    ...(formulaWrite ? { formulaWrite: true } : {}),
    ...(typeof formulaDepth === 'number' ? { formulaDepth } : {}),
    fields: eventFields,
    ...(fieldChanges.length > 0 ? { customFieldChanges: fieldChanges.map(eventSafeChange) } : {}),
    ...(lockResult
      ? {
          locks: lockResult.changed,
          ...(lockReason !== undefined ? { lockReason } : {}),
        }
      : {}),
    ...(patch.title !== undefined || deadlineChanged ? { title: after.title } : {}),
    ...(patch.title !== undefined && patch.title !== before.title
      ? { previousTitle: before.title }
      : {}),
    ...(patch.priority !== undefined && patch.priority !== before.priority
      ? { priority: after.priority, previousPriority: before.priority }
      : {}),
    ...(patch.deadline !== undefined
      ? {
          deadline: after.deadline?.toISOString() ?? null,
          ...(deadlineChanged ? { previousDeadline: before.deadline?.toISOString() ?? null } : {}),
        }
      : {}),
    ...(deadlineChanged
      ? {
          deadlineChanged: true,
          creatorId: after.creatorId,
          assigneeId: after.assigneeId,
          coexecutorIds: after.participants
            .filter((p) => p.role === 'coexecutor')
            .map((p) => p.userId),
        }
      : {}),
    ...(patch.projectId !== undefined
      ? { projectId: after.projectId, previousProjectId: row.projectId }
      : eventFields.includes('confidential')
        ? { projectId: after.projectId }
        : {}),
    ...(patch.nodeId !== undefined || nodeReset
      ? { nodeId: after.nodeId, previousNodeId: row.nodeId }
      : eventFields.includes('confidential')
        ? { nodeId: after.nodeId }
        : {}),
    ...(patch.parentId !== undefined
      ? { parentId: after.parentId, previousParentId: row.parentId }
      : projectChanged || eventFields.includes('confidential')
        ? { parentId: after.parentId }
        : {}),
  };
}

/** Публикует `task.updated` после перестановки карточки внутри той же стадии канбана (#1452). */
export async function emitTaskStageReorder(
  repo: Pick<TasksRepository, 'findWithParticipants'>,
  projects: ProjectReader,
  eventBus: EventBus,
  tx: TransactionClient,
  actor: Pick<AuthUser, 'id'>,
  taskId: string,
  stageId: string,
): Promise<void> {
  const task = await repo.findWithParticipants(taskId, tx);
  const audience = await filterActiveTaskAudience(
    projects,
    task,
    audienceIds(task, [actor.id]),
    tx,
    [actor.id],
  );
  await eventBus.emit(
    tx,
    TASK_EVENTS.UPDATED,
    { taskId: task.id, number: task.number, audience, fields: ['stageOrder'], stageId },
    { actorId: actor.id, aggregateType: 'task', aggregateId: task.id },
  );
}
