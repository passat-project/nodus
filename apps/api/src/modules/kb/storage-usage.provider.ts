import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type {
  StorageFileUsageRecord,
  StoragePrivacyDomain,
  StorageUsageContributor,
} from '../../core/ports/storage-usage.port.js';
import { mergeStorageUsage } from '../../core/ports/storage-usage.registry.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';

interface KbFileRow {
  fileId: string;
  pageId: string;
  title: string;
  pageStatus: string;
  spaceKind: string;
  projectId: string | null;
  readMode: string;
  spaceArchivedAt: Date | null;
  hasHiddenAncestor: boolean;
}

/**
 * Контрибьютор принадлежности файлов модуля «База знаний» (#1238, #1709, I3/I6):
 * fail-closed разделяет домены `secret_project` (проектные БЗ секретных проектов)
 * и `restricted_kb` (ограниченные и архивные БЗ, черновики/архивные статьи и статьи
 * внутри скрытых предков), обезличивая заголовки скрытых статей.
 */
@Injectable()
export class KbStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'kb';

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  async inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>> {
    const map = new Map<string, StorageFileUsageRecord>();
    if (fileIds.length === 0) return map;
    const db = tx ?? this.prisma;

    const rows = await db.$queryRaw<KbFileRow[]>(Prisma.sql`
      WITH RECURSIVE target_pages AS (
        SELECT DISTINCT f.page_id
        FROM kb_page_files f
        WHERE f.file_id = ANY(${fileIds}::uuid[])
      ),
      ancestors AS (
        SELECT p.id AS leaf_id, p.parent_id, FALSE AS hidden, 0 AS depth
        FROM kb_pages p
        INNER JOIN target_pages tp ON tp.page_id = p.id
        UNION ALL
        SELECT a.leaf_id, parent.parent_id, (a.hidden OR parent.status <> 'published'), a.depth + 1
        FROM ancestors a
        INNER JOIN kb_pages parent ON parent.id = a.parent_id
        WHERE a.depth < 50
      ),
      hidden_flags AS (
        SELECT leaf_id, BOOL_OR(hidden) AS has_hidden_ancestor
        FROM ancestors
        GROUP BY leaf_id
      )
      SELECT
        f.file_id AS "fileId",
        p.id AS "pageId",
        p.title,
        p.status AS "pageStatus",
        s.kind AS "spaceKind",
        s.project_id AS "projectId",
        s.read_mode AS "readMode",
        s.archived_at AS "spaceArchivedAt",
        COALESCE(hf.has_hidden_ancestor, FALSE) AS "hasHiddenAncestor"
      FROM kb_page_files f
      INNER JOIN kb_pages p ON p.id = f.page_id
      INNER JOIN kb_spaces s ON s.id = p.space_id
      LEFT JOIN hidden_flags hf ON hf.leaf_id = p.id
      WHERE f.file_id = ANY(${fileIds}::uuid[])
    `);

    const secretProjects = await this.resolveSecretProjectIds(rows, tx);
    for (const r of rows) {
      const rec = this.toRecord(r, secretProjects);
      map.set(rec.fileId, mergeStorageUsage(map.get(rec.fileId), rec));
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<KbFileRow[]>(Prisma.sql`
      WITH RECURSIVE target_pages AS (
        SELECT DISTINCT f.page_id
        FROM kb_page_files f
      ),
      ancestors AS (
        SELECT p.id AS leaf_id, p.parent_id, FALSE AS hidden, 0 AS depth
        FROM kb_pages p
        INNER JOIN target_pages tp ON tp.page_id = p.id
        UNION ALL
        SELECT a.leaf_id, parent.parent_id, (a.hidden OR parent.status <> 'published'), a.depth + 1
        FROM ancestors a
        INNER JOIN kb_pages parent ON parent.id = a.parent_id
        WHERE a.depth < 50
      ),
      hidden_flags AS (
        SELECT leaf_id, BOOL_OR(hidden) AS has_hidden_ancestor
        FROM ancestors
        GROUP BY leaf_id
      )
      SELECT
        f.file_id AS "fileId",
        p.id AS "pageId",
        p.title,
        p.status AS "pageStatus",
        s.kind AS "spaceKind",
        s.project_id AS "projectId",
        s.read_mode AS "readMode",
        s.archived_at AS "spaceArchivedAt",
        COALESCE(hf.has_hidden_ancestor, FALSE) AS "hasHiddenAncestor"
      FROM kb_page_files f
      INNER JOIN kb_pages p ON p.id = f.page_id
      INNER JOIN kb_spaces s ON s.id = p.space_id
      LEFT JOIN hidden_flags hf ON hf.leaf_id = p.id
    `);
    const secretProjects = await this.resolveSecretProjectIds(rows);
    return rows.map((r) => this.toRecord(r, secretProjects));
  }

  private async resolveSecretProjectIds(
    rows: readonly KbFileRow[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const projectIds = [
      ...new Set(
        rows
          .filter((r) => r.spaceKind === 'project' && r.projectId !== null)
          .map((r) => r.projectId!),
      ),
    ];
    if (projectIds.length === 0) return new Set();
    if (!this.projectReader) return new Set(projectIds);
    const states = await this.projectReader.knowledgeStates(projectIds, tx);
    return new Set(projectIds.filter((id) => states.get(id)?.visibility !== 'open'));
  }

  private toRecord(r: KbFileRow, secretProjects: ReadonlySet<string>): StorageFileUsageRecord {
    const domains: StoragePrivacyDomain[] = [];
    if (r.spaceKind === 'project' && (!r.projectId || secretProjects.has(r.projectId))) {
      domains.push('secret_project');
    }
    if (
      r.readMode === 'restricted' ||
      r.pageStatus !== 'published' ||
      r.spaceArchivedAt !== null ||
      r.hasHiddenAncestor
    ) {
      domains.push('restricted_kb');
    }
    const confidential = domains.length > 0;
    return {
      fileId: r.fileId,
      source: 'kb',
      contextId: confidential ? null : r.pageId,
      contextLabel: confidential ? 'Статья Базы знаний' : r.title,
      locked: false,
      confidential,
      ...(confidential ? { privacyDomains: domains } : {}),
    };
  }
}
