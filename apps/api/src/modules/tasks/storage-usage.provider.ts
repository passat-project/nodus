import { Inject, Injectable, Optional } from '@nestjs/common';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TaskAttachmentsRepository } from './attachments/task-attachments.repository.js';
import { loadSecretProjectIdsFailClosed } from './attachments/task-attachments-privacy.helper.js';

/**
 * Контрибьютор раздела «Хранилище» для вложений карточек задач (#495, #1238, Р5):
 * регистрируется в `StorageUsageRegistry` по статическому маркеру `storageUsageSource`.
 * Учитывает также откреплённые вложения (`detached_at != null`) и мягко удалённые задачи,
 * чтобы файлы конфиденциальных/секретных задач не теряли `confidential` в 30-дневной корзине.
 */
@Injectable()
export class TasksStorageUsageContributor implements StorageUsageContributor {
  static readonly storageUsageSource = 'tasks';
  readonly storageUsageSource = TasksStorageUsageContributor.storageUsageSource;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const out = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return out;
    const rows = await this.attachments.findAllByFileIdsForStorage(fileIds, tx);
    const secretProjectIds = await loadSecretProjectIdsFailClosed(
      this.projects,
      rows.map((r) => r.task.projectId),
      tx,
    );
    for (const row of rows) {
      const confidential =
        row.task.confidential ||
        (row.task.projectId !== null && secretProjectIds.has(row.task.projectId));
      const existing = out.get(row.fileId);
      if (!existing) {
        out.set(row.fileId, {
          fileId: row.fileId,
          source: 'task',
          contextId: row.task.id,
          contextLabel: `ПП-${row.task.number} · ${row.task.title}`,
          locked: false,
          confidential,
        });
      } else if (confidential && !existing.confidential) {
        out.set(row.fileId, { ...existing, confidential: true });
      }
    }
    return out;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.attachments.collectAllForStorage();
    const secretProjectIds = await loadSecretProjectIdsFailClosed(
      this.projects,
      rows.map((r) => r.task.projectId),
    );
    const byFile = new Map<string, StorageFileUsageRecord>();
    for (const row of rows) {
      const confidential =
        row.task.confidential ||
        (row.task.projectId !== null && secretProjectIds.has(row.task.projectId));
      const existing = byFile.get(row.fileId);
      if (!existing) {
        byFile.set(row.fileId, {
          fileId: row.fileId,
          source: 'task',
          contextId: row.task.id,
          contextLabel: `ПП-${row.task.number} · ${row.task.title}`,
          locked: false,
          confidential,
        });
      } else if (confidential && !existing.confidential) {
        byFile.set(row.fileId, { ...existing, confidential: true });
      }
    }
    return [...byFile.values()];
  }
}
