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
) {
  const lockedProjects = await lockProjects(deps.projects, tx, [row.projectId, body.projectId]);
  const preNodeProjectId = body.projectId !== undefined ? body.projectId : row.projectId;
  if (body.nodeId !== undefined && body.nodeId !== null && preNodeProjectId) {
    await deps.projects.lockNodeStructure(tx, preNodeProjectId);
  }
  if (body.parentId !== undefined || body.nodeId !== undefined) await deps.repo.lockTree(tx);
  if (body.parentId && body.parentId !== row.parentId && typeof deps.repo.lockMany === 'function') {
    await deps.repo.lockMany(tx, [id, body.parentId]);
    if (typeof deps.repo.findWithParticipants === 'function') {
      const freshParent = await deps.repo.findWithParticipants(body.parentId, tx).catch(() => null);
      if (!freshParent || ('deletedAt' in freshParent && freshParent.deletedAt != null)) {
        throw onMissingParent();
      }
      if (freshParent.systemState === 'closed') throw onClosedParent(body.parentId);
    }
  } else {
    await deps.repo.lock(tx, id);
  }
  return lockedProjects;
}
