import { Inject, Injectable, Optional } from '@nestjs/common';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StoragePrivacyDomain,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { mergeStorageUsage } from '../../core/ports/storage-usage.registry.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TaskAttachmentsRepository } from './attachments/task-attachments.repository.js';
import { loadSecretProjectIdsFailClosed } from './attachments/task-attachments-privacy.helper.js';

/**
 * Контрибьютор раздела «Хранилище» для вложений карточек задач (#495, #1238, #1709, Р5):
 * регистрируется в `StorageUsageRegistry` по статическому маркеру `storageUsageSource`.
 * Разделяет домены `private_task` (конфиденциальная задача) и `secret_project`
 * (секретный проект, fail-closed), сохраняя их для откреплённых вложений в корзине.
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
      const rec = this.toRecord(row, secretProjectIds);
      out.set(rec.fileId, mergeStorageUsage(out.get(rec.fileId), rec));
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
      const rec = this.toRecord(row, secretProjectIds);
      byFile.set(rec.fileId, mergeStorageUsage(byFile.get(rec.fileId), rec));
    }
    return [...byFile.values()];
  }

  private toRecord(
    row: {
      fileId: string;
      task: {
        id: string;
        number: number;
        title: string;
        confidential: boolean;
        projectId: string | null;
      };
    },
    secretProjectIds: ReadonlySet<string>,
  ): StorageFileUsageRecord {
    const domains: StoragePrivacyDomain[] = [];
    if (row.task.confidential) domains.push('private_task');
    if (row.task.projectId !== null && secretProjectIds.has(row.task.projectId)) {
      domains.push('secret_project');
    }
    const confidential = domains.length > 0;
    return {
      fileId: row.fileId,
      source: 'task',
      contextId: confidential ? null : row.task.id,
      contextLabel: confidential ? 'Задача' : `ПП-${row.task.number} · ${row.task.title}`,
      locked: false,
      confidential,
      ...(confidential ? { privacyDomains: domains } : {}),
    };
  }
}
