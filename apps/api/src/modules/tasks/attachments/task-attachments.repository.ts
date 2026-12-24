import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Привязка файла с минимальными полями задачи для прав, версий и корзины. */
export interface TaskAttachmentWithTask {
  id: string;
  taskId: string;
  fileId: string;
  uploadedById: string;
  detachedAt: Date | null;
  task: {
    id: string;
    number: number;
    title: string;
    systemState: string;
    typeId?: string;
    confidential: boolean;
    projectId: string | null;
    creatorId: string;
    assigneeId: string;
    deletedAt: Date | null;
    participants: { userId: string; role: string }[];
  };
}

/** Узкая проекция привязки без `participants` для «Хранилища» и OCR/text-access (без лишнего JOIN). */
export interface TaskAttachmentStorageRow {
  fileId: string;
  detachedAt: Date | null;
  task: {
    id: string;
    number: number;
    title: string;
    typeId?: string;
    projectId: string | null;
    confidential: boolean;
    deletedAt: Date | null;
  };
}

/** Общая проекция вложения с минимальными полями задачи (убирает дублирование `findByFile` / `findLiveByFileIds`). */
const ATTACHMENT_WITH_TASK_SELECT = {
  id: true,
  taskId: true,
  fileId: true,
  uploadedById: true,
  detachedAt: true,
  task: {
    select: {
      id: true,
      number: true,
      title: true,
      systemState: true,
      typeId: true,
      confidential: true,
      projectId: true,
      creatorId: true,
      assigneeId: true,
      deletedAt: true,
      participants: { select: { userId: true, role: true } },
    },
  },
} as const;

/**
 * Репозиторий вложений карточки задачи (`task_attachments`, #495):
 * единственная точка доступа к таблице вложений модуля `tasks`.
 */
@Injectable()
export class TaskAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Список активных вложений карточки задачи (`scope = 'card'`) в детерминированном порядке (`sortOrder`, `createdAt`). */
  findByTask(taskId: string, tx?: TransactionClient) {
    return this.client(tx).taskAttachment.findMany({
      where: { taskId, detachedAt: null, scope: 'card' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Одно активное вложение по `(taskId, id)`. */
  findById(taskId: string, attachmentId: string, tx?: TransactionClient) {
    return this.client(tx).taskAttachment.findFirst({
      where: { id: attachmentId, taskId, detachedAt: null },
    });
  }

  /** Количество активных вложений карточки (`scope = 'card'`, проверка лимита 20 под `FOR UPDATE tasks`). */
  countByTask(taskId: string, tx?: TransactionClient): Promise<number> {
    return this.client(tx).taskAttachment.count({
      where: { taskId, detachedAt: null, scope: 'card' },
    });
  }

  /** Следующий порядковый номер активного вложения задачи. */
  async nextSortOrder(taskId: string, tx?: TransactionClient): Promise<number> {
    const agg = await this.client(tx).taskAttachment.aggregate({
      where: { taskId, detachedAt: null, scope: 'card' },
      _max: { sortOrder: true },
    });
    return (agg._max.sortOrder ?? -1) + 1;
  }

  /** Создаёт строку привязки файла к задаче (`scope`: `'card'` | `'result'`). */
  create(
    data: {
      taskId: string;
      fileId: string;
      uploadedById: string;
      sortOrder: number;
      scope?: 'card' | 'result';
    },
    tx: TransactionClient,
  ) {
    return tx.taskAttachment.create({ data });
  }

  /** Живые вложения задачи по набору `fileIds` (проверка принадлежности и гидратация файлов итога, #1848). */
  findLiveByTaskAndFileIds(
    taskId: string,
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ id: string; fileId: string; scope: string }[]> {
    if (fileIds.length === 0) return Promise.resolve([]);
    return this.client(tx).taskAttachment.findMany({
      where: { taskId, detachedAt: null, fileId: { in: [...new Set(fileIds)] } },
      select: { id: true, fileId: true, scope: true },
    });
  }

  /** Батч-чтение живых вложений для пачки задач и `fileIds` (убирает N+1 в `buildTaskSubjectsBatch`, #1848). */
  findLiveByTasksAndFileIds(
    taskIds: readonly string[],
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ taskId: string; fileId: string }[]> {
    if (taskIds.length === 0 || fileIds.length === 0) return Promise.resolve([]);
    return this.client(tx).taskAttachment.findMany({
      where: {
        taskId: { in: [...new Set(taskIds)] },
        fileId: { in: [...new Set(fileIds)] },
        detachedAt: null,
      },
      select: { taskId: true, fileId: true },
    });
  }

  /** Все живые `fileId` со `scope = 'result'` конкретной задачи (для лимита черновиков при загрузке, #1848). */
  async findLiveResultFileIdsByTask(taskId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.client(tx).taskAttachment.findMany({
      where: { taskId, scope: 'result', detachedAt: null },
      select: { fileId: true },
    });
    return rows.map((row) => row.fileId);
  }

  /**
   * Один SQL-запрос с `NOT EXISTS` для брошенных непривязанных черновиков `scope = 'result'` старше `olderThan`:
   * исключает файлы, на которые ссылается любой живой `task_results` (включая legacy Bitrix24 в `attachment_ids`),
   * без N+1 и без забивания `LIMIT 500` давно привязанными живыми файлами итогов (#1848).
   */
  findStaleUnclaimedResultAttachments(
    olderThan: Date,
    tx?: TransactionClient,
  ): Promise<{ id: string; taskId: string; fileId: string }[]> {
    return this.client(tx).$queryRaw<{ id: string; taskId: string; fileId: string }[]>(Prisma.sql`
      SELECT ta.id, ta.task_id AS "taskId", ta.file_id AS "fileId"
      FROM task_attachments ta
      WHERE ta.scope = 'result'
        AND ta.detached_at IS NULL
        AND ta.created_at < ${olderThan}
        AND NOT EXISTS (
          SELECT 1
          FROM task_results tr
          WHERE tr.task_id = ta.task_id
            AND tr.deleted_at IS NULL
            AND (
              tr.file_ids ? ta.file_id::text
              OR (
                jsonb_typeof(tr.message_ids) = 'array'
                AND jsonb_array_length(tr.message_ids) = 0
                AND tr.attachment_ids ? ta.file_id::text
              )
            )
        )
      ORDER BY ta.created_at ASC, ta.id ASC
      LIMIT 500
    `);
  }

  /** Мягко открепляет набор вложений по `id` (уборка брошенных черновиков результатов). */
  async detachByIds(ids: readonly string[], tx?: TransactionClient): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await this.client(tx).taskAttachment.updateMany({
      where: { id: { in: [...new Set(ids)] }, detachedAt: null },
      data: { detachedAt: new Date() },
    });
    return res.count;
  }

  /** Мягко открепляет неиспользуемые прямые файлы итогов (`scope = 'result'`) при правке/удалении итога (#1848). */
  async detachResultFilesByFileIds(
    taskId: string,
    fileIds: readonly string[],
    tx: TransactionClient,
  ): Promise<string[]> {
    if (fileIds.length === 0) return [];
    const unique = [...new Set(fileIds)];
    const existing = await tx.taskAttachment.findMany({
      where: { taskId, scope: 'result', detachedAt: null, fileId: { in: unique } },
      select: { fileId: true },
    });
    if (existing.length === 0) return [];
    const ids = existing.map((row) => row.fileId);
    await tx.taskAttachment.updateMany({
      where: { taskId, scope: 'result', detachedAt: null, fileId: { in: ids } },
      data: { detachedAt: new Date() },
    });
    return ids;
  }

  /**
   * Мягко открепляет вложение от карточки (`detached_at = now`): файл исчезает из задачи
   * и чата, но строка привязки остаётся до физического `purge` из 30-дн. корзины,
   * сохраняя флаг `confidential` для «Хранилища» (#495).
   */
  async detachById(id: string, tx: TransactionClient): Promise<number> {
    const res = await tx.taskAttachment.updateMany({
      where: { id, detachedAt: null },
      data: { detachedAt: new Date() },
    });
    return res.count;
  }

  /** Удаляет все привязки по списку `fileIds` (при физическом purge из корзины). */
  async deleteByFileIds(fileIds: readonly string[], tx?: TransactionClient): Promise<number> {
    if (fileIds.length === 0) return 0;
    const res = await this.client(tx).taskAttachment.deleteMany({
      where: { fileId: { in: [...fileIds] } },
    });
    return res.count;
  }

  /** Все активные `fileId` задачи (для уборки при удалении задачи и чистке OCR при смене приватности). */
  async findFileIdsByTask(taskId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.client(tx).taskAttachment.findMany({
      where: { taskId, detachedAt: null },
      select: { fileId: true },
    });
    return rows.map((row) => row.fileId);
  }

  /** Все `fileId` вложений задач указанного проекта (чистка OCR при переводе проекта `open → secret`). */
  async findFileIdsByProject(projectId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.client(tx).taskAttachment.findMany({
      where: { task: { projectId } },
      select: { fileId: true },
    });
    return [...new Set(rows.map((row) => row.fileId))];
  }

  /** Все `fileId` вложений задач указанного типа (чистка OCR при переводе типа задачи в непубличный). */
  async findFileIdsByTaskType(typeId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.client(tx).taskAttachment.findMany({
      where: { task: { typeId } },
      select: { fileId: true },
    });
    return [...new Set(rows.map((row) => row.fileId))];
  }

  /**
   * Все привязки к файлу (включая `detached_at != null`) для `TaskFileAccess.check`:
   * позволяет ветировать доступ поверх `FileObject.ownerId` даже после открепления и восстановления из корзины.
   */
  findByFile(fileId: string, tx?: TransactionClient): Promise<TaskAttachmentWithTask[]> {
    return this.client(tx).taskAttachment.findMany({
      where: { fileId },
      select: ATTACHMENT_WITH_TASK_SELECT,
    });
  }

  /** Возвращает `taskId` среди привязанных к файлу живых задач, проходящих фильтр видимости. */
  async findVisibleTaskIdsForFile(
    fileId: string,
    where: Prisma.TaskWhereInput,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await this.client(tx).task.findMany({
      where: {
        AND: [{ attachments: { some: { fileId, detachedAt: null } } }, where],
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Активные привязки к живым задачам по набору `fileIds` (для `StorageFileTrashedTaskHandler`). */
  findLiveByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<TaskAttachmentWithTask[]> {
    if (fileIds.length === 0) return Promise.resolve([]);
    return this.client(tx).taskAttachment.findMany({
      where: {
        fileId: { in: [...fileIds] },
        detachedAt: null,
        task: { deletedAt: null },
      },
      select: ATTACHMENT_WITH_TASK_SELECT,
    });
  }

  /** Идентификаторы `fileId`, которые активно привязаны хотя бы к одной живой задаче (`detached_at IS NULL`). */
  async findLiveFileIds(fileIds: readonly string[], tx?: TransactionClient): Promise<Set<string>> {
    if (fileIds.length === 0) return new Set();
    const rows = await this.client(tx).taskAttachment.findMany({
      where: {
        fileId: { in: [...fileIds] },
        detachedAt: null,
        task: { deletedAt: null },
      },
      select: { fileId: true },
    });
    return new Set(rows.map((row) => row.fileId));
  }

  /** Все привязки по набору `fileIds` (включая откреплённые) для «Хранилища» и OCR. */
  findAllByFileIdsForStorage(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<TaskAttachmentStorageRow[]> {
    if (fileIds.length === 0) return Promise.resolve([]);
    return this.client(tx).taskAttachment.findMany({
      where: { fileId: { in: [...fileIds] } },
      select: {
        fileId: true,
        detachedAt: true,
        task: { select: STORAGE_TASK_SELECT },
      },
    });
  }

  /** Все привязки (включая откреплённые и удалённых задач) для полной переиндексации `file_usage_index`. */
  collectAllForStorage(): Promise<TaskAttachmentStorageRow[]> {
    return this.prisma.taskAttachment.findMany({
      select: { fileId: true, detachedAt: true, task: { select: STORAGE_TASK_SELECT } },
    });
  }
}

/** Общие поля задачи для индексации «Хранилища» (убирает дублирование select). */
const STORAGE_TASK_SELECT = {
  id: true,
  number: true,
  title: true,
  typeId: true,
  projectId: true,
  confidential: true,
  deletedAt: true,
} as const;
