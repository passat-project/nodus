import { Inject, Injectable, Optional } from '@nestjs/common';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageCleanupCandidateBucket,
  StorageFileUsageRecord,
  StoragePrivacyDomain,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { mergeStorageUsage } from '../../core/ports/storage-usage.registry.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../workflows/ports/process-catalog-reader.port.js';
import { TaskAttachmentsRepository } from './attachments/task-attachments.repository.js';
import { loadSecretProjectIdsFailClosed } from './attachments/task-attachments-privacy.helper.js';

/** Возраст брошенных черновых файлов результатов (`scope = 'result'`) до безопасной уборки (48 ч). */
const STALE_RESULT_DRAFT_MS = 48 * 60 * 60 * 1000;

/**
 * Контрибьютор раздела «Хранилище» для вложений карточек задач (#495, #1238, #1709, Р5):
 * регистрируется в `StorageUsageRegistry` по статическому маркеру `storageUsageSource`.
 * Разделяет домены `private_task` (конфиденциальная задача или непубличный тип задач)
 * и `secret_project` (секретный проект, fail-closed), сохраняя их для откреплённых вложений в корзине.
 */
@Injectable()
export class TasksStorageUsageContributor implements StorageUsageContributor {
  static readonly storageUsageSource = 'tasks';
  readonly storageUsageSource = TasksStorageUsageContributor.storageUsageSource;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const out = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return out;
    const rows = await this.attachments.findAllByFileIdsForStorage(fileIds, tx);
    if (rows.length === 0) return out;
    const [secretProjectIds, nonPublicTypeIds] = await Promise.all([
      loadSecretProjectIdsFailClosed(
        this.projects,
        rows.map((r) => r.task.projectId),
        tx,
      ),
      this.loadNonPublicTypeIds(),
    ]);
    for (const row of rows) {
      const rec = this.toRecord(row, secretProjectIds, nonPublicTypeIds);
      out.set(rec.fileId, mergeStorageUsage(out.get(rec.fileId), rec));
    }
    return out;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.attachments.collectAllForStorage();
    if (rows.length === 0) return [];
    const [secretProjectIds, nonPublicTypeIds] = await Promise.all([
      loadSecretProjectIdsFailClosed(
        this.projects,
        rows.map((r) => r.task.projectId),
      ),
      this.loadNonPublicTypeIds(),
    ]);
    const byFile = new Map<string, StorageFileUsageRecord>();
    for (const row of rows) {
      const rec = this.toRecord(row, secretProjectIds, nonPublicTypeIds);
      byFile.set(rec.fileId, mergeStorageUsage(byFile.get(rec.fileId), rec));
    }
    return [...byFile.values()];
  }

  /** Собирает брошенные непривязанные черновики файлов результатов старше 48 часов (#1848). */
  async collectCleanupCandidates(): Promise<StorageCleanupCandidateBucket[]> {
    const orphans = await this.findStaleUnclaimedResultDrafts();
    if (orphans.length === 0) return [];
    return [{ kind: 'unclaimed-and-exports', fileIds: orphans.map((o) => o.fileId) }];
  }

  /** Открепляет брошенные непривязанные черновики результатов и возвращает их `fileIds` в уборку. */
  async runCleanup(
    kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews',
  ): Promise<{ fileIds: string[] }> {
    if (kind !== 'unclaimed-and-exports') return { fileIds: [] };
    const orphans = await this.findStaleUnclaimedResultDrafts();
    if (orphans.length === 0) return { fileIds: [] };
    await this.attachments.detachByIds(orphans.map((o) => o.id));
    return { fileIds: [...new Set(orphans.map((o) => o.fileId))] };
  }

  private async findStaleUnclaimedResultDrafts(): Promise<{ id: string; fileId: string }[]> {
    if (typeof this.attachments.findStaleUnclaimedResultAttachments !== 'function') {
      return [];
    }
    const cutoff = new Date(Date.now() - STALE_RESULT_DRAFT_MS);
    return this.attachments.findStaleUnclaimedResultAttachments(cutoff);
  }

  /** Непубличные типы задач (`restricted` или `access.view !== null`, включая архивные). */
  private async loadNonPublicTypeIds(): Promise<ReadonlySet<string>> {
    const ids = this.catalog?.nonPublicTaskTypeIds
      ? await this.catalog.nonPublicTaskTypeIds()
      : this.catalog?.restrictedTaskTypeIds
        ? await this.catalog.restrictedTaskTypeIds()
        : [];
    return new Set(ids);
  }

  private toRecord(
    row: {
      fileId: string;
      detachedAt?: Date | null;
      task: {
        id: string;
        number: number;
        title: string;
        typeId?: string;
        confidential: boolean;
        projectId: string | null;
        deletedAt?: Date | null;
      };
    },
    secretProjectIds: ReadonlySet<string>,
    nonPublicTypeIds: ReadonlySet<string>,
  ): StorageFileUsageRecord {
    const domains: StoragePrivacyDomain[] = [];
    const isPrivateType =
      typeof row.task.typeId === 'string' && nonPublicTypeIds.has(row.task.typeId);
    if (row.task.confidential || isPrivateType) domains.push('private_task');
    if (row.task.projectId !== null && secretProjectIds.has(row.task.projectId)) {
      domains.push('secret_project');
    }
    const confidential = domains.length > 0;
    const deletedContextOnly =
      (row.detachedAt !== undefined && row.detachedAt !== null) ||
      (row.task.deletedAt !== undefined && row.task.deletedAt !== null);
    return {
      fileId: row.fileId,
      source: 'task',
      contextId: confidential ? null : row.task.id,
      contextLabel: confidential ? 'Задача' : `ПП-${row.task.number} · ${row.task.title}`,
      locked: false,
      confidential,
      ...(confidential ? { privacyDomains: domains } : {}),
      ...(deletedContextOnly ? { deletedContextOnly: true } : {}),
    };
  }
}
