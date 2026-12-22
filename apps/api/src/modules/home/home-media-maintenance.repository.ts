import { Injectable } from '@nestjs/common';
import { dashboardDocumentSchema } from '@nodus/contracts';

import {
  extractDashboardMediaFileIds,
  ORPHAN_MEDIA_GRACE_MS,
} from '../../core/dashboard/dashboard-media.helper.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';

/** Размер страницы keyset-обхода таблицы `report_files` (предотвращает starvation при >500 живых файлах). */
const SWEEP_PAGE_SIZE = 500;
/** Защитный потолок страниц за один запуск (до 50 000 привязок за цикл). */
const MAX_SWEEP_PAGES = 100;

interface ReportFileKey {
  ownerScope: string;
  ownerId: string;
  fileId: string;
}

/**
 * Репозиторий обслуживания таблицы `report_files` (главная и отчёты):
 * - синхронизирует удаление ссылок при физическом удалении файлов (`FILE_EVENTS.PURGED`);
 * - постранично по PK-курсору находит и транзакционно (под локом дашборда) удаляет
 *   «сирот» старше `ORPHAN_MEDIA_GRACE_MS`, которых нет в свежем документе.
 */
@Injectable()
export class HomeMediaMaintenanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Удаляет привязки `report_files` для физически удалённых файлов из хранилища. */
  async deleteByFileIds(fileIds: readonly string[]): Promise<number> {
    const unique = [...new Set(fileIds.filter(Boolean))];
    if (unique.length === 0) return 0;
    const res = await this.prisma.reportFile.deleteMany({
      where: { fileId: { in: unique } },
    });
    return res.count;
  }

  /**
   * Постранично обходит `report_files` по keyset-курсору `(ownerScope, ownerId, fileId)`
   * и под тем же локом, что используют писатели (`pg_advisory_xact_lock` для `home`,
   * `SELECT ... FOR UPDATE` по `reports` для `report`), перечитывает актуальный документ
   * внутри транзакции и удаляет сирот старше `graceWindowMs`.
   * Возвращает уникальные `fileId`, у которых больше не осталось ссылок в `report_files`.
   */
  async sweepOrphans(graceWindowMs: number = ORPHAN_MEDIA_GRACE_MS): Promise<string[]> {
    const cutoff = new Date(Date.now() - graceWindowMs);
    const freedAll = new Set<string>();
    let cursor: ReportFileKey | null = null;

    for (let page = 0; page < MAX_SWEEP_PAGES; page += 1) {
      const candidates = await this.fetchCandidatesPage(cutoff, cursor);
      if (candidates.length === 0) break;

      const last = candidates[candidates.length - 1]!;
      cursor = {
        ownerScope: last.ownerScope,
        ownerId: last.ownerId,
        fileId: last.fileId,
      };

      const byOwner = new Map<string, { ownerScope: string; ownerId: string; fileIds: string[] }>();
      for (const row of candidates) {
        const key = `${row.ownerScope}:${row.ownerId}`;
        const bucket = byOwner.get(key);
        if (bucket) bucket.fileIds.push(row.fileId);
        else
          byOwner.set(key, {
            ownerScope: row.ownerScope,
            ownerId: row.ownerId,
            fileIds: [row.fileId],
          });
      }

      for (const group of byOwner.values()) {
        const freed = await this.sweepOwnerGroup(group, cutoff);
        for (const id of freed) freedAll.add(id);
      }

      if (candidates.length < SWEEP_PAGE_SIZE) break;
    }

    return [...freedAll];
  }

  /** Читает следующую страницу кандидатов по составному PK `(owner_scope, owner_id, file_id)`. */
  private async fetchCandidatesPage(
    cutoff: Date,
    cursor: ReportFileKey | null,
  ): Promise<ReportFileKey[]> {
    if (!cursor) {
      return this.prisma.reportFile.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { ownerScope: true, ownerId: true, fileId: true },
        orderBy: [{ ownerScope: 'asc' }, { ownerId: 'asc' }, { fileId: 'asc' }],
        take: SWEEP_PAGE_SIZE,
      });
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ owner_scope: string; owner_id: string; file_id: string }>
    >(Prisma.sql`
      SELECT owner_scope, owner_id, file_id
      FROM report_files
      WHERE created_at < ${cutoff}
        AND (owner_scope, owner_id, file_id) > (${cursor.ownerScope}, ${cursor.ownerId}, ${cursor.fileId}::uuid)
      ORDER BY owner_scope ASC, owner_id ASC, file_id ASC
      LIMIT ${SWEEP_PAGE_SIZE}
    `);
    return rows.map((row) => ({
      ownerScope: row.owner_scope,
      ownerId: row.owner_id,
      fileId: row.file_id,
    }));
  }

  /**
   * Внутри транзакции берёт блокировку владельца (`home` / `report`), перечитывает свежий
   * документ дашборда и удаляет только действительно неиспользуемые привязки старше `cutoff`.
   */
  private async sweepOwnerGroup(
    group: { ownerScope: string; ownerId: string; fileIds: string[] },
    cutoff: Date,
  ): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      if (group.ownerScope === 'home') {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('home:media:' || ${group.ownerId}))`,
        );
      } else if (group.ownerScope === 'report') {
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM reports WHERE id = ${group.ownerId}::uuid FOR UPDATE`,
        );
      }

      const dashboard = await tx.dashboard.findUnique({
        where: { scope_scopeId: { scope: group.ownerScope, scopeId: group.ownerId } },
        select: { document: true },
      });

      let referenced: Set<string>;
      if (!dashboard?.document) {
        referenced = new Set<string>();
      } else {
        const parsed = dashboardDocumentSchema.safeParse(dashboard.document);
        // При невалидной схеме пропускаем группу, чтобы не удалить живые файлы.
        if (!parsed.success) return [];
        referenced = extractDashboardMediaFileIds(parsed.data);
      }

      const orphanIds = group.fileIds.filter((fileId) => !referenced.has(fileId));
      if (orphanIds.length === 0) return [];

      await tx.reportFile.deleteMany({
        where: {
          ownerScope: group.ownerScope,
          ownerId: group.ownerId,
          fileId: { in: orphanIds },
          createdAt: { lt: cutoff },
        },
      });

      const stillReferenced = await tx.reportFile.findMany({
        where: { fileId: { in: orphanIds } },
        select: { fileId: true },
        distinct: ['fileId'],
      });
      const keep = new Set(stillReferenced.map((row) => row.fileId));
      return orphanIds.filter((id) => !keep.has(id));
    });
  }
}
