import type { SystemFileRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FileObjectReader } from '../../../core/ports/file-object-reader.port.js';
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
