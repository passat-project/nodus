import {
  ErrorCode,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  Permission,
  TASK_EVENTS,
  type AuthUser,
  type TaskBranch,
  type TaskBranchNode,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import type { TaskCreationScope } from './task-creation-scope.service.js';
import { stageDto } from './task-dto.mapper.js';
import { filterSecretProjectAudience } from './task-project-move.guard.js';
import type { TasksQueryRepository } from './tasks-query.repository.js';
import type { TasksRepository } from './tasks.repository.js';

/** Потолок подъёма по цепочке родителей при построении ветки задачи. */
const MAX_BRANCH_DEPTH = 50;

/**
 * Собирает дерево ветки задачи от корневого предка (#343):
 * невидимые зрителю узлы маскируются (показывается только номер без названия и стадии).
 */
export async function buildTaskBranch(
  startId: string,
  viewer: Viewer,
  reads: TasksQueryRepository,
  catalog: ProcessCatalogReader,
): Promise<TaskBranch> {
  let rootId = startId;
  for (let guard = 0; guard < MAX_BRANCH_DEPTH; guard++) {
    const parentId = await reads.parentIdOf(rootId);
    if (!parentId) break;
    rootId = parentId;
  }
  const ids = await reads.subtreeIds(rootId);
  const [rows, visible] = await Promise.all([
    reads.branchRows(ids),
    reads.visibleIdsAmong(ids, visibleTasksWhere(viewer, 'all')),
  ]);
  const seen = new Set(visible);
  const stages = new Map(
    (await catalog.stagesByIds([...new Set(rows.map((r) => r.stageId))])).map((s) => [s.id, s]),
  );

  /** Рекурсивный построитель узла ветки с маскировкой скрытых задач. */
  const build = (nodeId: string): TaskBranchNode => {
    const r = rows.find((x) => x.id === nodeId)!;
    const isVisible = seen.has(r.id);
    const stageRow = stages.get(r.stageId);
    const stage = isVisible && stageRow ? stageDto(stageRow) : null;
    return {
      id: r.id,
      number: r.number,
      title: isVisible ? r.title : `ПП-${r.number}`,
      hidden: !isVisible,
      stageName: isVisible ? (stageRow?.name ?? null) : null,
      stageColor: stage?.color ?? null,
      systemState: stage?.systemState ?? null,
      children: rows.filter((c) => c.parentId === r.id).map((c) => build(c.id)),
    };
  };

  return { root: build(rootId) };
}

/** Контекст проверки прав, замков и аудита для каскадного переноса подзадач (#557). */
export interface CascadeNodeMoveContext {
  actor: AuthUser;
  isProjectManagement: boolean;
  catalog: ProcessCatalogReader;
  /** Возвращает ID видимых актёру задач среди переданного набора (`visibleTasksWhere`). */
  visibleIds?: (ids: readonly string[]) => Promise<string[]>;
  emitMoved?: (
    tx: TransactionClient,
    taskId: string,
    previousNodeId: string | null,
    nextNodeId: string | null,
  ) => Promise<void>;
}

/**
 * Каскадно блокирует (`FOR UPDATE ORDER BY id ASC`), проверяет права, замки/стадию
 * и совместимость папки (#665) для всех живых подзадач дерева при переносе
 * родительской задачи внутри проекта (#557), затем обновляет `node_id` и эмитит аудит.
 */
export async function cascadeSubtasksNodeMove(
  tx: TransactionClient,
  repo: Pick<TasksRepository, 'findLiveDescendants' | 'updateNodesBulk'> &
    Partial<Pick<TasksRepository, 'lockMany'>>,
  scope: Pick<TaskCreationScope, 'assertChange'>,
  rootTaskId: string,
  targetProjectId: string | null,
  nextNodeId: string | null,
  ctx?: CascadeNodeMoveContext,
): Promise<string[]> {
  if (typeof repo.findLiveDescendants !== 'function') return [];
  const initial = (await repo.findLiveDescendants(tx, rootTaskId)).filter(
    (d) => d.projectId === targetProjectId,
  );
  if (initial.length === 0) return [];
  let descendants = initial;
  if (typeof repo.lockMany === 'function') {
    await repo.lockMany(
      tx,
      initial.map((d) => d.id),
    );
    // Перечитываем потомков ПОСЛЕ захвата `FOR UPDATE` (защита от TOCTOU со сменой стадии/замков).
    descendants = (await repo.findLiveDescendants(tx, rootTaskId)).filter(
      (d) => d.projectId === targetProjectId,
    );
    if (descendants.length === 0) return [];
  }
  const ids = descendants.map((d) => d.id);

  const stageIds = [
    ...new Set(descendants.map((d) => d.stageId).filter((s): s is string => Boolean(s))),
  ];
  const stages =
    ctx && stageIds.length > 0
      ? new Map((await ctx.catalog.stagesByIds(stageIds, tx)).map((s) => [s.id, s]))
      : new Map<string, { readOnlyFields?: readonly string[] }>();

  const visibleSet = ctx?.visibleIds ? new Set(await ctx.visibleIds(ids)) : null;
  const checkedScopes = new Set<string>();

  for (const child of descendants) {
    if (ctx) {
      // Невидимые актёру (конфиденциальные/ограниченные) потомки не могут быть изменены
      // или раскрыты: немедленный нейтральный 403 до проверок замков/стадий/scope (IDOR).
      if (visibleSet !== null && !visibleSet.has(child.id)) {
        throw DomainException.forbidden('Cannot move subtasks without edit permission');
      }
      const isDirectEditor = child.creatorId === ctx.actor.id || child.assigneeId === ctx.actor.id;
      const canManageAny = ctx.actor.permissions.includes(Permission.TASK_MANAGE_ANY);
      const canEditChild = child.confidential
        ? isDirectEditor
        : isDirectEditor || canManageAny || ctx.isProjectManagement;
      if (!canEditChild) {
        throw DomainException.forbidden('Cannot move subtasks without edit permission');
      }
      // В `LOCKABLE_SYSTEM_KEYS` перенос `projectId`/`nodeId` контролируется единым ключом `'project'`.
      if (child.stageId && stages.get(child.stageId)?.readOnlyFields?.includes('project')) {
        throw new DomainException(
          ErrorCode.STAGE_FIELD_READ_ONLY,
          'Field is read-only on the current stage',
          { fields: ['project'] },
        );
      }
      const locks = fieldLocksOf(child.fieldLocks);
      if (locks.project) {
        const denial = lockDenialOf(
          locks,
          ['project'],
          lockActorOf(ctx.actor, child.creatorId ?? ''),
          undefined,
        );
        if (denial) {
          throw new DomainException(
            ErrorCode.FIELD_LOCKED,
            'Subtask folder is locked',
            denial,
            422,
          );
        }
      }
    }
    const scopeKey = `${child.typeId}:${child.projectId ?? ''}:${child.nodeId ?? ''}`;
    if (!checkedScopes.has(scopeKey)) {
      await scope.assertChange(
        { typeId: child.typeId, projectId: child.projectId, nodeId: child.nodeId },
        { nodeId: nextNodeId },
        tx,
      );
      checkedScopes.add(scopeKey);
    }
  }
  await repo.updateNodesBulk(tx, ids, nextNodeId);
  if (ctx?.emitMoved) {
    for (const child of descendants) {
      if (child.nodeId !== nextNodeId) {
        await ctx.emitMoved(tx, child.id, child.nodeId, nextNodeId);
      }
    }
  }
  return ids;
}

/** Публикует `task.updated` для подзадачи после каскадного переноса папки (#557). */
export async function emitCascadeTaskNodeMove(
  repo: Pick<TasksRepository, 'findWithParticipants'>,
  eventBus: EventBus,
  tx: TransactionClient,
  actor: Pick<AuthUser, 'id'>,
  taskId: string,
  previousNodeId: string | null,
  nextNodeId: string | null,
  projects?: ProjectReader,
): Promise<void> {
  const after = await repo.findWithParticipants(taskId, tx);
  const rawAudience = audienceIds(after, [after.assigneeId]);
  // Внешние участники задач закрытого проекта не видят структуру папок (`nodeId`)
  // и не должны получать события переноса папок ни по активным, ни по закрытым подзадачам (#1794; fail-closed W3-04).
  const audience = await filterSecretProjectAudience(projects, after.projectId, rawAudience, tx);
  await eventBus.emit(
    tx,
    TASK_EVENTS.UPDATED,
    {
      taskId,
      number: after.number,
      // Не добавляем `actor.id` насильно: событие уходит только участникам самой подзадачи.
      audience,
      fields: ['nodeId'],
      nodeId: nextNodeId,
      previousNodeId,
    },
    { actorId: actor.id, aggregateType: 'task', aggregateId: taskId },
  );
}
