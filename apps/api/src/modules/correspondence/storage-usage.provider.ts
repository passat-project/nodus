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

interface LetterFileRow {
  fileId: string;
  letterId: string;
  regNumber: string | null;
  registeredAt: Date | null;
  subject: string;
  confidential: boolean;
  projectId: string | null;
  deletedAt: Date | null;
}

function letterLabel(row: LetterFileRow, isPrivate: boolean): string {
  if (row.deletedAt !== null) return 'Письмо';
  if (row.regNumber) return `Письмо ${row.regNumber}`;
  if (isPrivate) return 'Письмо';
  return row.subject ? row.subject.slice(0, 80) : 'Письмо';
}

/**
 * Контрибьютор принадлежности файлов модуля `correspondence` (#1238, #1709, I3/I6):
 * - все вложения живых писем помечаются `locked: true`;
 * - конфиденциальные письма, незарегистрированные входящие и черновики исходящих
 *   получают домен `letter_confidential`;
 * - письма секретных проектов (fail-closed) дополнительно получают домен `secret_project`;
 * - для мягко удалённых приватных писем сохраняются `privacyDomains` с `deletedContextOnly: true`,
 *   чтобы файлы в корзине не теряли приватность до физического удаления.
 */
@Injectable()
export class CorrespondenceStorageUsageContributor implements StorageUsageContributor {
  readonly storageUsageSource = 'correspondence';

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

    const rows = await db.$queryRaw<LetterFileRow[]>(Prisma.sql`
      SELECT la.file_id AS "fileId", l.id AS "letterId",
             l.reg_number AS "regNumber", l.registered_at AS "registeredAt",
             l.subject, l.confidential, l.project_id AS "projectId",
             l.deleted_at AS "deletedAt"
      FROM letter_attachments la
      INNER JOIN letters l ON l.id = la.letter_id
      WHERE la.file_id = ANY(${fileIds}::uuid[])
    `);

    const secretProjects = await this.resolveSecretProjectIds(rows, tx);
    for (const r of rows) {
      const rec = this.toRecord(r, secretProjects);
      if (!rec) continue;
      map.set(rec.fileId, mergeStorageUsage(map.get(rec.fileId), rec));
    }
    return map;
  }

  async collectAll(): Promise<StorageFileUsageRecord[]> {
    const rows = await this.prisma.$queryRaw<LetterFileRow[]>(Prisma.sql`
      SELECT la.file_id AS "fileId", l.id AS "letterId",
             l.reg_number AS "regNumber", l.registered_at AS "registeredAt",
             l.subject, l.confidential, l.project_id AS "projectId",
             l.deleted_at AS "deletedAt"
      FROM letter_attachments la
      INNER JOIN letters l ON l.id = la.letter_id
    `);
    const secretProjects = await this.resolveSecretProjectIds(rows);
    const out: StorageFileUsageRecord[] = [];
    for (const r of rows) {
      const rec = this.toRecord(r, secretProjects);
      if (rec) out.push(rec);
    }
    return out;
  }

  private async resolveSecretProjectIds(
    rows: readonly LetterFileRow[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const projectIds = [
      ...new Set(rows.map((r) => r.projectId).filter((v): v is string => v !== null)),
    ];
    if (projectIds.length === 0) return new Set();
    if (!this.projectReader) return new Set(projectIds);
    const states = await this.projectReader.knowledgeStates(projectIds, tx);
    return new Set(projectIds.filter((id) => states.get(id)?.visibility !== 'open'));
  }

  private toRecord(
    r: LetterFileRow,
    secretProjects: ReadonlySet<string>,
  ): StorageFileUsageRecord | null {
    const domains: StoragePrivacyDomain[] = [];
    if (r.confidential || r.registeredAt === null) {
      domains.push('letter_confidential');
    }
    if (r.projectId !== null && secretProjects.has(r.projectId)) {
      domains.push('secret_project');
    }
    const confidential = domains.length > 0;
    const isDeleted = r.deletedAt !== null;
    if (isDeleted && !confidential) return null;
    return {
      fileId: r.fileId,
      source: 'letter',
      contextId: isDeleted ? null : r.letterId,
      contextLabel: letterLabel(r, confidential),
      locked: !isDeleted,
      confidential,
      ...(confidential ? { privacyDomains: domains } : {}),
      ...(isDeleted ? { deletedContextOnly: true } : {}),
    };
  }
}
