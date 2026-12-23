import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { mergeStorageUsage } from '../../core/ports/storage-usage.registry.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';

interface ReportFileUsageRow {
  fileId: string;
  ownerScope: string;
  ownerId: string;
  section: string | null;
  projectId: string | null;
  title: string | null;
  isPublicShared: boolean;
}

/**
 * Контрибьютор принадлежности медиа-файлов «Отчётов» и «Главной» (#1238, #1466, I3/I6/I8):
 * сообщает реестру «Хранилища» все живые привязки из `report_files`, при этом
 * обезличивает и помечает `confidential: true` личные (`personal`) и секретные проектные
 * отчёты, чтобы их названия не утекали администратору хранилища без соответствующих прав.
 */
@Injectable()
export class ReportsStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'report';

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  /** Must-be-fresh проверка набора `fileIds` в `report_files` (перед корзиной и переиндексацией). */
  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<ReportFileUsageRow[]>(Prisma.sql`
      SELECT
        rf.file_id AS "fileId",
        rf.owner_scope AS "ownerScope",
        rf.owner_id AS "ownerId",
        r.section AS "section",
        r.project_id::text AS "projectId",
        r.title AS "title",
        EXISTS (
          SELECT 1 FROM report_shares rs
          WHERE rs.report_id = r.id AND rs.subject_kind = 'all'
        ) AS "isPublicShared"
      FROM report_files rf
      LEFT JOIN reports r
        ON rf.owner_scope = 'report' AND r.id::text = rf.owner_id
      WHERE rf.file_id = ANY(${fileIds}::uuid[])
    `);

    const secretProjects = await this.resolveSecretProjectIds(rows, tx);
    for (const row of rows) {
      const rec = this.toUsageRecord(row, secretProjects);
      // При привязке одного файла к нескольким отчётам (например personal + shared)
      // сводим детерминированно с сохранением `confidential: true` по OR.
      map.set(rec.fileId, mergeStorageUsage(map.get(rec.fileId), rec));
    }
    return map;
  }

  /** Полный сбор ссылок `report_files` для пересчёта `file_usage_index`. */
  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<ReportFileUsageRow[]>(Prisma.sql`
      SELECT
        rf.file_id AS "fileId",
        rf.owner_scope AS "ownerScope",
        rf.owner_id AS "ownerId",
        r.section AS "section",
        r.project_id::text AS "projectId",
        r.title AS "title",
        EXISTS (
          SELECT 1 FROM report_shares rs
          WHERE rs.report_id = r.id AND rs.subject_kind = 'all'
        ) AS "isPublicShared"
      FROM report_files rf
      LEFT JOIN reports r
        ON rf.owner_scope = 'report' AND r.id::text = rf.owner_id
    `);
    const secretProjects = await this.resolveSecretProjectIds(rows);
    return rows.map((row) => this.toUsageRecord(row, secretProjects));
  }

  /** Определяет, какие `projectId` из выборки являются секретными (fail-closed, без расчёта формул и с пробросом `tx`). */
  private async resolveSecretProjectIds(
    rows: readonly ReportFileUsageRow[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const projectIds = [
      ...new Set(
        rows
          .filter((r) => r.ownerScope === 'report' && r.section === 'project' && r.projectId)
          .map((r) => r.projectId!),
      ),
    ];
    if (projectIds.length === 0) return new Set();
    if (!this.projectReader) {
      // Fail-closed: без read-порта проектов считаем все проектные отчёты секретными.
      return new Set(projectIds);
    }
    // Лёгкий батчевый запрос видимости проектов внутри текущей транзакции (без `refsFor` и формул).
    const states = await this.projectReader.knowledgeStates(projectIds, tx);
    return new Set(projectIds.filter((id) => states.get(id)?.visibility !== 'open'));
  }

  /** Преобразует строку `report_files` в запись принадлежности «Хранилища» с учётом приватности. */
  private toUsageRecord(
    row: ReportFileUsageRow,
    secretProjects: ReadonlySet<string>,
  ): StorageFileUsageRecord {
    if (row.ownerScope === 'home') {
      return {
        fileId: row.fileId,
        source: 'report',
        contextId: null,
        contextLabel: 'Главная страница',
        locked: false,
        confidential: false,
      };
    }
    if (row.section === 'personal') {
      // Чужие личные отчёты не раскрывают названия и помечаются доменом `personal_report` (I8, #1709).
      return {
        fileId: row.fileId,
        source: 'report',
        contextId: null,
        contextLabel: 'Личный отчёт',
        locked: false,
        confidential: true,
        privacyDomains: ['personal_report'],
      };
    }
    if (row.section === 'project') {
      if (!row.projectId || secretProjects.has(row.projectId)) {
        return {
          fileId: row.fileId,
          source: 'report',
          contextId: null,
          contextLabel: 'Проектный отчёт',
          locked: false,
          confidential: true,
          privacyDomains: ['secret_project'],
        };
      }
      return {
        fileId: row.fileId,
        source: 'report',
        contextId: row.ownerId,
        contextLabel: row.title ?? 'Отчёт',
        locked: false,
        confidential: false,
      };
    }
    if (row.section === 'templates' || (row.section === 'shared' && row.isPublicShared)) {
      return {
        fileId: row.fileId,
        source: 'report',
        contextId: row.ownerId,
        contextLabel: row.title ?? 'Отчёт',
        locked: false,
        confidential: false,
      };
    }
    // Fail-closed: удалённые отчёты (`section === null`), ограниченные `shared` без `subject_kind='all'` и неизвестные разделы (#1709).
    return {
      fileId: row.fileId,
      source: 'report',
      contextId: null,
      contextLabel: 'Отчёт',
      locked: false,
      confidential: true,
      privacyDomains: ['personal_report'],
    };
  }
}
