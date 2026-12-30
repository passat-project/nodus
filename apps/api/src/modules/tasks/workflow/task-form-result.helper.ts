import type { SystemFileRef, TransitionFormInput } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { FileObjectReader } from '../../../core/ports/file-object-reader.port.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
  WorkflowFormMeta,
} from '../../../core/ports/workflow-entity.port.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { ResultRevisions, ResultTask } from '../activity/result-revisions.js';
import { extractDirectResultFileIds } from '../activity/result-files.helper.js';
import { assertTaskResultFilesExist } from '../activity/results-mutation.helper.js';
import type { ResultsRepository } from '../activity/results.repository.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';

/** Зависимости обработки прямых файлов итога в окне перехода (#1848, #1916). */
export interface TaskFormResultFilesDeps {
  resultsRepo?: ResultsRepository;
  attachments?: TaskAttachmentsRepository;
  fileReader?: FileObjectReader;
}

/** Зависимости применения секции результата в окне перехода (#380, #1848, #1916). */
export interface ApplyTaskFormResultDeps extends TaskFormResultFilesDeps {
  messages: ChatMessageAccess;
  revisions: ResultRevisions;
}

/**
 * Применяет секцию результата из окна перехода задачи: проверяет право `canCheck`,
 * сообщения/вложения беседы, валидирует или наследует прямые `fileIds` и создаёт
 * новую ревизию итога в рамках общей транзакции перехода.
 */
export async function applyTaskFormResult(
  deps: ApplyTaskFormResultDeps,
  tx: TransactionClient,
  taskId: string,
  current: ResultTask,
  actor: WorkflowActor,
  canCheck: boolean,
  inputResult: NonNullable<TransitionFormInput['result']>,
  meta?: WorkflowFormMeta,
): Promise<NonNullable<WorkflowFormApplied['result']>> {
  if (!canCheck && !meta?.pressCompletion && !meta?.automation) {
    throw DomainException.forbidden('Result change not allowed');
  }
  const messageIds = [...new Set(inputResult.messageIds)];
  const attachmentIds = [...new Set(inputResult.attachmentIds ?? [])];
  // Чужое/удалённое/чужая беседа — одинаковый 404 (без оракула).
  const snaps = await deps.messages.taskMessages(taskId, messageIds, actor.id, tx);
  if (snaps.length !== messageIds.length) {
    throw DomainException.notFound('Message not found');
  }
  // Выбранный файл обязан быть вложением этих сообщений (#965).
  const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
  if (attachmentIds.some((id) => !allowed.has(id))) {
    throw DomainException.notFound('Attachment not found');
  }
  // Прямые файлы результата (#1848, #1916): валидация переданных или наследование живых от предыдущей ревизии.
  const fileIds = await resolveTaskFormResultFileIds(deps, taskId, inputResult.fileIds, tx);
  const filesMeta = await buildTaskFormResultFilesMeta(deps.fileReader, fileIds, tx);
  const created = await deps.revisions.create(
    tx,
    actor.id,
    current,
    {
      text: inputResult.text,
      messageIds,
      attachmentIds,
      ...(fileIds.length > 0 ? { fileIds } : {}),
    },
    snaps,
    {
      fromTransition: true,
      ...(filesMeta.length > 0 ? { filesMeta } : {}),
      ...(meta?.targetSystemState ? { effectiveSystemState: meta.targetSystemState } : {}),
    },
  );
  return {
    resultId: created.result.id,
    fileCount: created.fileCount,
    messageCount: messageIds.length,
  };
}

/**
 * Валидирует переданные прямые `fileIds` итога или наследует живые прямые файлы
 * предыдущей актуальной ревизии, если поле `fileIds` не передано (`undefined`, #1848, #1916).
 */
export async function resolveTaskFormResultFileIds(
  deps: TaskFormResultFilesDeps,
  taskId: string,
  requestedFileIds: readonly string[] | undefined,
  tx: TransactionClient,
): Promise<string[]> {
  if (requestedFileIds !== undefined) {
    const unique = [...new Set(requestedFileIds)];
    if (unique.length > 0) {
      await assertTaskResultFilesExist(taskId, unique, deps.attachments, tx);
    }
    return unique;
  }
  if (!deps.resultsRepo) return [];
  const previous = await deps.resultsRepo.findCurrent(taskId, tx);
  if (!previous) return [];
  const prevIds = extractDirectResultFileIds(previous);
  if (prevIds.length === 0 || !deps.attachments) return prevIds;
  const live = await deps.attachments.findLiveByTaskAndFileIds(taskId, prevIds, tx);
  const liveSet = new Set(live.map((item) => item.fileId));
  return prevIds.filter((id) => liveSet.has(id));
}

/** Собирает метаданные прямых файлов итога для системной карточки `task_result_set` (#1848). */
export async function buildTaskFormResultFilesMeta(
  fileReader: FileObjectReader | undefined,
  fileIds: readonly string[],
  tx: TransactionClient,
): Promise<SystemFileRef[]> {
  if (fileIds.length === 0 || !fileReader) return [];
  const refs = await fileReader.refs(fileIds, tx);
  const byId = new Map(refs.map((ref) => [ref.id, ref]));
  const out: SystemFileRef[] = [];
  for (const fileId of fileIds.slice(0, 20)) {
    const ref = byId.get(fileId);
    if (!ref) continue;
    out.push({ fileId, name: ref.name, mime: ref.mime, size: ref.size });
  }
  return out;
}
