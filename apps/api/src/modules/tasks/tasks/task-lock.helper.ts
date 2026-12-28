import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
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
 * `lockAffectedProjects(id ASC)` → `lockNodeStructure` → `lockTree` → `lockMany/lock` (W3-09, W3-13).
 * Сначала фиксируем строки всех затронутых проектов по `id ASC`, чтобы `lockNodeStructure`
 * (берущий `FOR UPDATE` целевого проекта) никогда не инвертировал порядок между двумя проектами.
 */
export async function lockEditTargets(
  tx: TransactionClient,
  deps: {
    projects: ProjectReader;
    repo: Pick<TasksRepository, 'lock' | 'lockMany' | 'lockTree' | 'findWithParticipants'>;
  },
  id: string,
  row: { projectId: string | null; parentId: string | null },
  body: { projectId?: string | null; nodeId?: string | null; parentId?: string | null },
  lockProjects: (
    projects: ProjectReader,
    tx: TransactionClient,
    ids: readonly (string | null | undefined)[],
  ) => Promise<Map<string, { visibility: 'open' | 'secret'; status: string }>>,
  onClosedParent: (parentId: string) => Error,
  onMissingParent: () => Error,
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
  const taskIdsToLock = [
    id,
    ...(reparenting && body.parentId ? [body.parentId] : []),
    ...(reparenting && row.parentId ? [row.parentId] : []),
  ];
  if (taskIdsToLock.length > 1 && typeof deps.repo.lockMany === 'function') {
    await deps.repo.lockMany(tx, taskIdsToLock);
    if (typeof deps.repo.findWithParticipants === 'function') {
      if (reparenting && body.parentId) {
        const freshParent = await deps.repo
          .findWithParticipants(body.parentId, tx)
          .catch(() => null);
        if (!freshParent || ('deletedAt' in freshParent && freshParent.deletedAt != null)) {
          throw onMissingParent();
        }
        if (freshParent.systemState === 'closed') throw onClosedParent(body.parentId);
      }
      // Запрет открепления подзадачи от уже закрытого старого родителя (перепроверка под FOR UPDATE, #1965).
      if (reparenting && row.parentId) {
        const freshOldParent = await deps.repo
          .findWithParticipants(row.parentId, tx)
          .catch(() => null);
        if (
          freshOldParent &&
          !('deletedAt' in freshOldParent && freshOldParent.deletedAt != null) &&
          freshOldParent.systemState === 'closed'
        ) {
          throw onClosedParent(row.parentId);
        }
      }
    }
  } else {
    await deps.repo.lock(tx, id);
  }
  return lockedProjects;
}
