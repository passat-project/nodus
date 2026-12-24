import {
  attachmentPreviewKind,
  isPdfDerivativeCandidate,
  type Paginated,
  type SystemFileRef,
  type TaskResult,
  type TaskResultFile,
  type UserRef,
} from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  type SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import type { FileObjectReader } from '../../../core/ports/file-object-reader.port.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ChatMessageAccess } from '../../chat/message-access.port.js';
import type { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';

/** Считает общее число живых файлов итога (из сообщений чата + прямые файлы `file_ids`, #1848). */
export async function countTotalResultFiles(
  taskId: string,
  resultMessageIds: readonly string[],
  resultAttachmentIds: readonly string[],
  resultFileIds: readonly string[],
  deps: { messages: ChatMessageAccess; attachments?: TaskAttachmentsRepository },
  tx?: TransactionClient,
): Promise<number> {
  const chatCount =
    resultMessageIds.length > 0 || resultAttachmentIds.length > 0
      ? await deps.messages.countResultAttachments(
          taskId,
          resultMessageIds,
          resultAttachmentIds,
          tx,
        )
      : 0;
  const directCount =
    resultFileIds.length > 0
      ? deps.attachments
        ? (await deps.attachments.findLiveByTaskAndFileIds(taskId, resultFileIds, tx)).length
        : resultFileIds.length
      : 0;
  return chatCount + directCount;
}

/** Минимальная строка результата для извлечения прямых `fileIds`. */
export interface ResultFilesRowLike {
  messageIds: unknown;
  attachmentIds: unknown;
  fileIds?: unknown;
}

/** Извлекает список строковых UUID из JSONB-поля Prisma. */
export function jsonUuidList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

/**
 * Возвращает список прямых `fileId` результата задачи (#1848):
 * сначала читает `fileIds`; для мигрированных из Bitrix24 записей без `messageIds`
 * дополнительно проверяет `attachmentIds` как потенциальные `fileId` задачи.
 */
export function extractDirectResultFileIds(row: ResultFilesRowLike): string[] {
  const direct = jsonUuidList(row.fileIds);
  if (direct.length > 0) return [...new Set(direct)];
  const msgIds = jsonUuidList(row.messageIds);
  const attIds = jsonUuidList(row.attachmentIds);
  if (msgIds.length === 0 && attIds.length > 0) {
    return [...new Set(attIds)];
  }
  return [];
}

/** Зависимости для батч-гидратации прямых файлов итогов задачи. */
export interface ResultFilesHydrationDeps {
  attachments?: TaskAttachmentsRepository;
  fileReader?: FileObjectReader;
  signedUrls?: SignedUrlService;
}

/** Строка таблицы `task_results`, достаточная для сборки DTO `TaskResult`. */
export interface TaskResultRowLike extends ResultFilesRowLike {
  id: string;
  text: string;
  authorId: string;
  createdAt: Date;
  updatedAt?: Date | null;
}

/**
 * Батч-гидратация прямых файлов итогов задачи (#1848, 0 N+1):
 * 1 запрос живых `task_attachments` задачи + 1 запрос `fileReader.refs`.
 * Удалённые или откреплённые файлы автоматически фильтруются.
 */
export async function hydrateTaskResultFiles(
  taskId: string,
  rows: readonly ResultFilesRowLike[],
  deps: ResultFilesHydrationDeps,
  tx?: TransactionClient,
): Promise<Map<string, TaskResultFile>> {
  const out = new Map<string, TaskResultFile>();
  if (!deps.attachments || !deps.fileReader || !deps.signedUrls || rows.length === 0) {
    return out;
  }

  const allFileIds = [...new Set(rows.flatMap((row) => extractDirectResultFileIds(row)))];
  if (allFileIds.length === 0) return out;

  const [liveAttachments, fileRefs] = await Promise.all([
    deps.attachments.findLiveByTaskAndFileIds(taskId, allFileIds, tx),
    deps.fileReader.refs(allFileIds, tx),
  ]);
  const attachmentByFileId = new Map(liveAttachments.map((att) => [att.fileId, att]));
  const refById = new Map(fileRefs.map((ref) => [ref.id, ref]));

  for (const fileId of allFileIds) {
    const att = attachmentByFileId.get(fileId);
    const ref = refById.get(fileId);
    if (!att || !ref) continue;
    const previewKind = attachmentPreviewKind(ref.name, ref.mime);
    out.set(fileId, {
      id: att.id,
      fileId,
      name: ref.name,
      mime: ref.mime,
      size: ref.size,
      previewKind,
      url: deps.signedUrls.fileContentUrl(fileId, {
        ...(ref.version !== undefined ? { version: ref.version } : {}),
        ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
      }),
      pdfUrl:
        previewKind === 'office' && isPdfDerivativeCandidate(ref.name)
          ? deps.signedUrls.fileDerivativeUrl(fileId, 'pdf')
          : null,
    });
  }

  return out;
}

/** Собирает упорядоченный массив гидратированных файлов для одной строки итога. */
export function resolveFilesForResult(
  row: ResultFilesRowLike,
  byFileId: ReadonlyMap<string, TaskResultFile>,
): TaskResultFile[] {
  const ids = extractDirectResultFileIds(row);
  const files: TaskResultFile[] = [];
  for (const fileId of ids) {
    const item = byFileId.get(fileId);
    if (item) files.push(item);
  }
  return files;
}

/** Собирает метаданные файлов для системной карточки `task_result_set` в чате (#1848). */
export function toSystemResultFiles(files: readonly TaskResultFile[]): SystemFileRef[] {
  return files.slice(0, 20).map((f) => ({
    fileId: f.fileId,
    name: f.name,
    mime: f.mime,
    size: f.size,
  }));
}

/** Собирает DTO `TaskResult` с правами правки/удаления и гидратированными прямыми файлами (#1848). */
export function toTaskResultDto(
  row: TaskResultRowLike,
  author: UserRef,
  filesById: ReadonlyMap<string, TaskResultFile>,
  access: { canEdit: boolean; canCheck: boolean },
  viewerId: string,
  opts?: { isClosed?: boolean },
): TaskResult {
  const canModify = access.canEdit || (access.canCheck && row.authorId === viewerId);
  const fileIds = extractDirectResultFileIds(row);
  // У закрытой задачи вложения неизменяемы (`TASK_CLOSED_ATTACHMENTS`), поэтому итог с файлами нельзя удалить.
  const canDelete = canModify && !(opts?.isClosed && fileIds.length > 0);
  return {
    id: row.id,
    text: row.text,
    messageIds: jsonUuidList(row.messageIds),
    attachmentIds: jsonUuidList(row.attachmentIds),
    fileIds,
    files: resolveFilesForResult(row, filesById),
    author,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
    canEdit: canModify,
    canDelete,
  };
}

/** Гидратирует авторов и файлы для страницы итогов задачи и формирует курсорный ответ (#1848). */
export async function buildResultsPage(
  taskId: string,
  rows: readonly TaskResultRowLike[],
  safeLimit: number,
  access: { canEdit: boolean; canCheck: boolean },
  userId: string,
  deps: { profiles: UserProfileReader; files: ResultFilesHydrationDeps },
  opts?: { isClosed?: boolean },
): Promise<Paginated<TaskResult>> {
  const page = rows.slice(0, safeLimit);
  const [refsList, filesById] = await Promise.all([
    deps.profiles.findRefs([...new Set(page.map((r) => r.authorId))]),
    hydrateTaskResultFiles(taskId, page, deps.files),
  ]);
  const refs = new Map(refsList.map((r) => [r.id, r]));
  const last = page[page.length - 1];
  return {
    items: page.map((r) =>
      toTaskResultDto(
        r,
        refs.get(r.authorId) ?? { id: r.authorId, displayName: '—', avatarUrl: null },
        filesById,
        access,
        userId,
        opts,
      ),
    ),
    nextCursor:
      rows.length > safeLimit && last
        ? encodeCursor({ c: last.createdAt.toISOString(), id: last.id })
        : null,
  };
}
