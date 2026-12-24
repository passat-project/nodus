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

  /** Список активных вложений задачи в детерминированном порядке (`sortOrder`, `createdAt`). */
  findByTask(taskId: string, tx?: TransactionClient) {
    return this.client(tx).taskAttachment.findMany({
      where: { taskId, detachedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Одно активное вложение по `(taskId, id)`. */
  findById(taskId: string, attachmentId: string, tx?: TransactionClient) {
    return this.client(tx).taskAttachment.findFirst({
      where: { id: attachmentId, taskId, detachedAt: null },
    });
  }

  /** Количество активных вложений задачи (проверка лимита 20 под `FOR UPDATE tasks`). */
  countByTask(taskId: string, tx?: TransactionClient): Promise<number> {
    return this.client(tx).taskAttachment.count({ where: { taskId, detachedAt: null } });
  }

  /** Следующий порядковый номер активного вложения задачи. */
  async nextSortOrder(taskId: string, tx?: TransactionClient): Promise<number> {
    const agg = await this.client(tx).taskAttachment.aggregate({
      where: { taskId, detachedAt: null },
      _max: { sortOrder: true },
    });
    return (agg._max.sortOrder ?? -1) + 1;
  }

  /** Создаёт строку привязки файла к задаче. */
  create(
    data: { taskId: string; fileId: string; uploadedById: string; sortOrder: number },
    tx: TransactionClient,
  ) {
    return tx.taskAttachment.create({ data });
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
      select: {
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
      },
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
      select: {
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
      },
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

  /**
   * Узкие привязки по набору `fileIds` (включая `detached_at != null` и мягко удалённые задачи, без `participants`) —
   * для `TasksStorageUsageContributor` и `TaskFileAccess.isTextDenied`, чтобы файлы из
   * конфиденциальных/секретных задач не теряли `confidential` в 30-дневной корзине (#495).
   */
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
        task: {
          select: {
            id: true,
            number: true,
            title: true,
            typeId: true,
            projectId: true,
            confidential: true,
            deletedAt: true,
          },
        },
      },
    });
  }

  /** Все привязки (включая откреплённые и удалённых задач) для полной переиндексации `file_usage_index`. */
  collectAllForStorage(): Promise<
    {
      fileId: string;
      task: {
        id: string;
        number: number;
        title: string;
        typeId?: string;
        projectId: string | null;
        confidential: boolean;
      };
    }[]
  > {
    return this.prisma.taskAttachment.findMany({
      select: {
        fileId: true,
        task: {
          select: {
            id: true,
            number: true,
            title: true,
            typeId: true,
            projectId: true,
            confidential: true,
          },
        },
      },
    });
  }
}
