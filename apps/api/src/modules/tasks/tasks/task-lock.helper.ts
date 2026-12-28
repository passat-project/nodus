import { ErrorCode } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { MAX_SYNC_REPARENT_SUBTREE } from './task-reparent.helper.js';
import type { TasksRepository } from './tasks.repository.js';

/** Запускает транзакцию через `runRetryable` (с фолбэком на `run` для unit-моков). */
export function runTaskTx<T>(
  txRunner: TransactionRunner,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn);
}

/**
 * Единый канонический порядок блокировок `project → nodeStructure → task` (W3-09):
 * берёт `lockProject` по известному или прочитанному `projectId` ДО `lockNodeStructure`
 * и `tasks.lock(tx, taskId)` (поскольку `lockNodeStructure` сам берёт `FOR UPDATE` проекта).
 */
export async function lockProjectThenTask(
  tx: TransactionClient,
  deps: {
    tasks: Pick<TasksRepository, 'lock' | 'findWithParticipants'>;
    projects?: Pick<ProjectReader, 'lockProject' | 'lockNodeStructure'>;
  },
  taskId: string,
  hintProjectId?: string | null,
  opts: { lockNodeStructure?: boolean } = {},
): Promise<void> {
  let projectId = hintProjectId ?? null;
  if (projectId === null && typeof deps.tasks.findWithParticipants === 'function') {
    const prelim = await deps.tasks.findWithParticipants(taskId, tx).catch(() => null);
    projectId = prelim?.projectId ?? null;
  }
  if (projectId && typeof deps.projects?.lockProject === 'function') {
    await deps.projects.lockProject(tx, projectId);
  }
  if (
    projectId &&
    opts.lockNodeStructure &&
    typeof deps.projects?.lockNodeStructure === 'function'
  ) {
    await deps.projects.lockNodeStructure(tx, projectId);
  }
  await deps.tasks.lock(tx, taskId);
}

/**
 * Берёт блокировки для `TaskEditService.update` в каноническом порядке:
 * `lockAffectedProjects(id ASC)` → `lockNodeStructure` → `lockTree` → `lockMany/lock(id ASC)` (W3-09, W3-13).
 * При смене родителя после захвата `lockTree` (состав дерева заморожен) собирает
 * ID живых потомков и блокирует `[id, newParent, oldParent, ...descendants]` одним
 * вызовом `lockMany` по `id ASC` — исключает AB-BA deadlock с `RelationsService` (#1965).
 * Проверки видимости и закрытости родителей выполняются позже в `verifyReparentInTx`
 * под тем же `FOR UPDATE` (исключает 409-оракул по невидимому родителю).
 */
export async function lockEditTargets(
  tx: TransactionClient,
  deps: {
    projects: ProjectReader;
    repo: Pick<TasksRepository, 'lock' | 'lockMany' | 'lockTree'> &
      Partial<Pick<TasksRepository, 'findLiveDescendants'>>;
  },
  id: string,
  row: { projectId: string | null; nodeId?: string | null; parentId: string | null },
  body: { projectId?: string | null; nodeId?: string | null; parentId?: string | null },
  lockProjects: (
    projects: ProjectReader,
    tx: TransactionClient,
    ids: readonly (string | null | undefined)[],
  ) => Promise<Map<string, { visibility: 'open' | 'secret'; status: string }>>,
  extraProjectIds: readonly (string | null | undefined)[] = [],
) {
  const lockedProjects = await lockProjects(deps.projects, tx, [
    row.projectId,
    body.projectId,
    ...extraProjectIds,
  ]);
  const preNodeProjectId = body.projectId !== undefined ? body.projectId : row.projectId;
  if (body.nodeId !== undefined && body.nodeId !== null && preNodeProjectId) {
    await deps.projects.lockNodeStructure(tx, preNodeProjectId);
  }
  const reparenting = body.parentId !== undefined && body.parentId !== row.parentId;
  if (body.parentId !== undefined || body.nodeId !== undefined) await deps.repo.lockTree(tx);
  const placeChanging =
    (body.projectId !== undefined && body.projectId !== row.projectId) ||
    (body.nodeId !== undefined && body.nodeId !== (row.nodeId ?? null));
  let descendantIds: string[] = [];
  // Выгружаем и блокируем поддерево ТОЛЬКО при реальной смене проекта/папки и с жёстким
  // `LIMIT = MAX_SYNC_REPARENT_SUBTREE + 1`, чтобы не материализовать и не лочить тысячи строк (#1965).
  if (
    reparenting &&
    body.parentId &&
    placeChanging &&
    typeof deps.repo.findLiveDescendants === 'function'
  ) {
    const found = await deps.repo.findLiveDescendants(tx, id, MAX_SYNC_REPARENT_SUBTREE + 1);
    if (found.length > MAX_SYNC_REPARENT_SUBTREE) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Subtree is too large for synchronous reparent',
        { count: found.length, limit: MAX_SYNC_REPARENT_SUBTREE },
      );
    }
    descendantIds = found.map((d) => d.id);
  }
  const taskIdsToLock = [
    id,
    ...(reparenting && body.parentId ? [body.parentId] : []),
    ...(reparenting && row.parentId ? [row.parentId] : []),
    ...descendantIds,
  ];
  if (taskIdsToLock.length > 1 && typeof deps.repo.lockMany === 'function') {
    await deps.repo.lockMany(tx, taskIdsToLock);
  } else {
    await deps.repo.lock(tx, id);
  }
  return lockedProjects;
}
