import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

export type ReportRecord = Prisma.ReportGetPayload<{ include: { shares: true } }>;
export type ReportFolderRecord = Prisma.ReportFolderGetPayload<object>;
export type ReportShareRecord = Prisma.ReportShareGetPayload<object>;

/** Максимум личных отчётов на одного сотрудника (общий лимит создания и автопосева, #1466, #1843). */
export const MAX_PERSONAL_REPORTS_PER_USER = 200;

/**
 * Единственная точка доступа к таблицам модуля «Отчёты» (`report_folders`, `reports`,
 * `report_shares`, `report_favorites`, `report_files` и `dashboards` со `scope = 'report'`, #1466).
 */
@Injectable()
export class ReportsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Advisory-лок дерева папок в рамках транзакции на `(section, ownerId)` против гонки циклов A↔B (C1). */
  async lockFolderTree(
    tx: TransactionClient,
    section: string,
    ownerId: string | null,
  ): Promise<void> {
    const key = `report_folders:${section}:${ownerId ?? 'global'}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  /** Блокирует строку отчёта (`FOR UPDATE`) — единый порядок локов: сначала `reports`, затем `dashboards`. */
  async lockReport(tx: TransactionClient, reportId: string): Promise<{ id: string } | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "reports" WHERE "id" = ${reportId}::uuid FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  /** Единый advisory-лок медиа Главной (совпадает с `HomeDashboardRepository.lockHomeMedia`, DATA #1466). */
  async lockHomeMedia(tx: TransactionClient, scopeId = 'default'): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`home:media:${scopeId}`}))`;
  }

  /** Блокирует строку документа `dashboards(scope='report', scope_id=reportId)` (`FOR UPDATE`). */
  async lockDashboard(
    tx: TransactionClient,
    reportId: string,
  ): Promise<{ id: string; revision: number } | null> {
    const rows = await tx.$queryRaw<{ id: string; revision: number }[]>`
      SELECT "id", "revision"
      FROM "dashboards"
      WHERE "scope" = 'report' AND "scope_id" = ${reportId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  findFolderById(id: string, tx?: TransactionClient): Promise<ReportFolderRecord | null> {
    return (tx ?? this.prisma).reportFolder.findUnique({ where: { id } });
  }

  listFolders(
    where: Prisma.ReportFolderWhereInput,
    tx?: TransactionClient,
  ): Promise<ReportFolderRecord[]> {
    return (tx ?? this.prisma).reportFolder.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  createFolder(
    data: Prisma.ReportFolderUncheckedCreateInput,
    tx: TransactionClient,
  ): Promise<ReportFolderRecord> {
    return tx.reportFolder.create({ data });
  }

  updateFolder(
    id: string,
    data: Prisma.ReportFolderUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<ReportFolderRecord> {
    return tx.reportFolder.update({ where: { id }, data });
  }

  /** Удаление папки с переносом дочерних папок и отчётов на уровень выше в той же транзакции. */
  async deleteFolderLiftChildren(
    tx: TransactionClient,
    folderId: string,
    newParentId: string | null,
  ): Promise<void> {
    await tx.reportFolder.updateMany({
      where: { parentId: folderId },
      data: { parentId: newParentId },
    });
    await tx.report.updateMany({
      where: { folderId },
      data: { folderId: newParentId },
    });
    await tx.reportFolder.delete({ where: { id: folderId } });
  }

  findReportById(id: string, tx?: TransactionClient): Promise<ReportRecord | null> {
    return (tx ?? this.prisma).report.findUnique({
      where: { id },
      include: { shares: true },
    });
  }

  findReportBySystemCode(code: string, tx?: TransactionClient): Promise<{ id: string } | null> {
    return (tx ?? this.prisma).report.findUnique({
      where: { systemCode: code },
      select: { id: true },
    });
  }

  /** Возвращает только те `fileId`, которые реально привязаны к `(ownerScope, ownerId)` в `report_files` (I8). */
  async findBoundMediaFileIds(
    ownerScope: 'home' | 'report',
    ownerId: string,
    fileIds: readonly string[],
  ): Promise<string[]> {
    if (fileIds.length === 0) return [];
    const rows = await this.prisma.reportFile.findMany({
      where: { ownerScope, ownerId, fileId: { in: [...fileIds] } },
      select: { fileId: true },
    });
    return rows.map((r) => r.fileId);
  }

  /** Батчевая выборка отчётов по набору UUID (без N+1 в контрибьюторе файлов и пикерах). */
  findReportsByIds(ids: readonly string[], tx?: TransactionClient): Promise<ReportRecord[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return Promise.resolve([]);
    return (tx ?? this.prisma).report.findMany({
      where: { id: { in: unique } },
      include: { shares: true },
    });
  }

  listReports(
    where: Prisma.ReportWhereInput,
    tx?: TransactionClient,
    take = 500,
  ): Promise<ReportRecord[]> {
    return (tx ?? this.prisma).report.findMany({
      where,
      include: { shares: true },
      orderBy: [{ isSystem: 'desc' }, { updatedAt: 'desc' }],
      take,
    });
  }

  /** Блокирует квоту личных отчётов пользователя в транзакции и возвращает текущее количество. */
  async countPersonalByOwnerLocked(tx: TransactionClient, ownerId: string): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`reports:personal-quota:${ownerId}`}))`;
    return tx.report.count({ where: { section: 'personal', ownerId } });
  }

  createReport(
    data: Prisma.ReportUncheckedCreateInput,
    tx: TransactionClient,
  ): Promise<ReportRecord> {
    return tx.report.create({ data, include: { shares: true } });
  }

  updateReport(
    id: string,
    data: Prisma.ReportUncheckedUpdateInput,
    tx: TransactionClient,
  ): Promise<ReportRecord> {
    return tx.report.update({ where: { id }, data, include: { shares: true } });
  }

  async deleteReport(tx: TransactionClient, reportId: string): Promise<void> {
    await tx.dashboard.deleteMany({ where: { scope: 'report', scopeId: reportId } });
    await tx.report.delete({ where: { id: reportId } });
  }

  findDashboard(scope: 'home' | 'report', scopeId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).dashboard.findUnique({
      where: { scope_scopeId: { scope, scopeId } },
    });
  }

  upsertDashboard(
    tx: TransactionClient,
    params: {
      reportId: string;
      schemaVersion: number;
      revision: number;
      document: Prisma.InputJsonValue;
      updatedBy: string | null;
      existingId?: string;
    },
  ) {
    if (params.existingId) {
      return tx.dashboard.update({
        where: { id: params.existingId },
        data: {
          schemaVersion: params.schemaVersion,
          revision: params.revision,
          document: params.document,
          updatedBy: params.updatedBy,
        },
      });
    }
    return tx.dashboard.create({
      data: {
        scope: 'report',
        scopeId: params.reportId,
        schemaVersion: params.schemaVersion,
        revision: params.revision,
        document: params.document,
        updatedBy: params.updatedBy,
      },
    });
  }

  async replaceShares(
    tx: TransactionClient,
    reportId: string,
    rules: readonly { subjectKind: string; subjectId: string | null; level: string }[],
  ): Promise<ReportShareRecord[]> {
    await tx.reportShare.deleteMany({ where: { reportId } });
    if (rules.length === 0) return [];
    await tx.reportShare.createMany({
      data: rules.map((r) => ({
        reportId,
        subjectKind: r.subjectKind,
        subjectId: r.subjectId,
        level: r.level,
      })),
    });
    return tx.reportShare.findMany({ where: { reportId } });
  }

  async favoriteReportIds(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.reportFavorite.findMany({
      where: { userId },
      select: { reportId: true },
    });
    return new Set(rows.map((r) => r.reportId));
  }

  async setFavorite(userId: string, reportId: string, isFavorite: boolean): Promise<void> {
    if (isFavorite) {
      await this.prisma.reportFavorite.upsert({
        where: { userId_reportId: { userId, reportId } },
        create: { userId, reportId },
        update: {},
      });
    } else {
      await this.prisma.reportFavorite.deleteMany({ where: { userId, reportId } });
    }
  }

  findReportFileBindings(fileId: string): Promise<{ ownerId: string }[]> {
    return this.prisma.reportFile.findMany({
      where: { ownerScope: 'report', fileId },
      select: { ownerId: true },
    });
  }

  /** Быстрая проверка наличия метки автопосева личного отчёта на сотрудника («засев один раз», #1843). */
  async hasPersonalSeed(userId: string, templateCode: string): Promise<boolean> {
    const row = await this.prisma.reportPersonalSeed.findUnique({
      where: { userId_templateCode: { userId, templateCode } },
      select: { userId: true },
    });
    return row !== null;
  }

  /** Атомарно резервирует право первичного автопосева в транзакции (`ON CONFLICT DO NOTHING`, #1843). */
  async claimPersonalSeed(
    tx: TransactionClient,
    userId: string,
    templateCode: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>`
      INSERT INTO "report_personal_seeds" ("user_id", "template_code")
      VALUES (${userId}::uuid, ${templateCode})
      ON CONFLICT ("user_id", "template_code") DO NOTHING
      RETURNING "user_id"
    `;
    return rows.length > 0;
  }
}
