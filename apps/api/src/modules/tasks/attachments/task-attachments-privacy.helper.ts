import { ErrorCode, Permission, TASK_ATTACHMENT_LIMITS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles } from '../access/task-access.js';
import type { ResultsRepository } from '../activity/results.repository.js';
import type { TaskAttachmentsRepository } from './task-attachments.repository.js';

/** Защитный потолок всех живых файлов результатов (`scope = 'result'`) на одну задачу (#1848). */
const MAX_TOTAL_RESULT_FILES_PER_TASK = 500;

/**
 * Единая fail-closed проверка секретности проектов для вложений задач (#495, ADR-0050):
 * при непустом `projectId`, если порт проектов недоступен (`!projects`, например
 * выключен фичефлаг `projects` по I10), запись проекта отсутствует или `visibility === 'secret'`,
 * проект считается секретным — исключает утечку OCR/текста и флага `confidential` в «Хранилище».
 */
export async function loadSecretProjectIdsFailClosed(
  projects: ProjectReader | undefined,
  rawIds: readonly (string | null | undefined)[],
  tx?: TransactionClient,
): Promise<Set<string>> {
  const ids = [
    ...new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  ];
  const secret = new Set<string>();
  if (ids.length === 0) return secret;
  if (!projects) {
    for (const id of ids) secret.add(id);
    return secret;
  }
  const states = await projects.knowledgeStates(ids, tx);
  for (const id of ids) {
    const state = states.get(id);
    if (!state || state.visibility === 'secret') {
      secret.add(id);
    }
  }
  return secret;
}

/** Fail-closed проверка секретности одного проекта внутри или вне транзакции. */
export async function isProjectSecretFailClosed(
  projects: ProjectReader | undefined,
  projectId: string | null | undefined,
  tx?: TransactionClient,
): Promise<boolean> {
  if (!projectId) return false;
  const secret = await loadSecretProjectIdsFailClosed(projects, [projectId], tx);
  return secret.has(projectId);
}

/**
 * Перепроверка границ видимости задачи под `FOR UPDATE tasks` внутри транзакции (`tx`)
 * без открытия второго соединения пула (защита от TOCTOU `confidential` / секретный проект
 * и pool-starvation `P2028`, #495). При потере видимости бросает 404 без оракула.
 */
export async function assertTaskVisibleInTx(
  projects: ProjectReader | undefined,
  user: AuthUser,
  task: {
    confidential: boolean;
    projectId: string | null;
    systemState: string;
    creatorId: string;
    assigneeId: string;
    participants: readonly { userId: string; role: string }[];
  },
  tx: TransactionClient,
): Promise<void> {
  const myRoles = actorRoles(task, user.id);
  if (task.confidential && myRoles.size === 0) {
    throw DomainException.notFound('Task not found');
  }
  if (!task.projectId) return;
  const secret = await isProjectSecretFailClosed(projects, task.projectId, tx);
  if (!secret) return;
  if (user.permissions.includes(Permission.PROJECT_VIEW_SECRET)) return;
  // Внешний участник активной задачи закрытого проекта имеет доступ к ней и её вложениям (#1794).
  if (myRoles.size > 0 && Boolean(task.systemState) && task.systemState !== 'closed') return;
  if (!projects || typeof projects.rolesIn !== 'function') {
    throw DomainException.notFound('Task not found');
  }
  const rolesByProject = await projects.rolesIn(user.id, [task.projectId], tx);
  const roles = rolesByProject[task.projectId] ?? [];
  if (roles.length === 0) {
    throw DomainException.notFound('Task not found');
  }
}

/** Проверяет допустимый размер загружаемого вложения задачи (≤ 200 МиБ). */
export function assertAttachmentFileSize(size: number): void {
  if (size > TASK_ATTACHMENT_LIMITS.maxFileBytes) {
    throw new DomainException(
      ErrorCode.TASK_ATTACHMENT_TOO_LARGE,
      'Task attachment exceeds 200 MB limit',
      { maxBytes: TASK_ATTACHMENT_LIMITS.maxFileBytes },
      413,
    );
  }
}

/** Проверяет лимит вложений карточки (`scope = 'card'`) или непривязанных черновиков результата (`scope = 'result'`, #1848). */
export async function assertAttachmentUploadLimit(
  taskId: string,
  isResultScope: boolean,
  deps: { attachments: TaskAttachmentsRepository; resultsRepo?: ResultsRepository },
  tx: TransactionClient,
): Promise<void> {
  if (!isResultScope) {
    const count = await deps.attachments.countByTask(taskId, tx);
    if (count >= TASK_ATTACHMENT_LIMITS.maxFiles) {
      throw new DomainException(ErrorCode.TASK_ATTACHMENT_LIMIT, 'Attachment limit reached', {
        maxFiles: TASK_ATTACHMENT_LIMITS.maxFiles,
      });
    }
    return;
  }
  if (typeof deps.attachments.findLiveResultFileIdsByTask !== 'function') return;
  const liveResultFiles = await deps.attachments.findLiveResultFileIdsByTask(taskId, tx);
  const referenced = deps.resultsRepo
    ? await deps.resultsRepo.findReferencedFileIds(taskId, tx)
    : new Set<string>();
  const unclaimedDrafts = liveResultFiles.filter((fid) => !referenced.has(fid)).length;
  if (
    unclaimedDrafts >= TASK_ATTACHMENT_LIMITS.maxResultFiles ||
    liveResultFiles.length >= MAX_TOTAL_RESULT_FILES_PER_TASK
  ) {
    throw new DomainException(ErrorCode.TASK_ATTACHMENT_LIMIT, 'Attachment limit reached', {
      maxFiles: TASK_ATTACHMENT_LIMITS.maxResultFiles,
    });
  }
}

/** Запрещает прямое удаление через `DELETE /attachments/:id` для файла, на который ссылается живой итог задачи. */
export async function assertResultAttachmentDeletable(
  taskId: string,
  attachment: { fileId: string; scope?: string },
  resultsRepo: ResultsRepository | undefined,
  tx: TransactionClient,
): Promise<void> {
  if (attachment.scope !== 'result' || !resultsRepo) return;
  const referenced = await resultsRepo.findReferencedFileIds(taskId, tx);
  if (referenced.has(attachment.fileId)) {
    throw new DomainException(ErrorCode.CONFLICT, 'Result file is referenced by an active result');
  }
}
