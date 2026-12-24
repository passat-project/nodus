import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  REPORT_EVENTS,
  normalizeDashboardDocument,
  type AuthUser,
  type CreateReportBody,
  type ReportDetail,
  type ReportSharesResponse,
  type SaveDashboardBody,
  type UpdateReportBody,
  type UpdateReportSharesBody,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import {
  cloneReportFileBindings,
  extractDashboardMediaFileIds,
  pruneOrphanedReportFiles,
} from '../../core/dashboard/dashboard-media.helper.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import {
  PROJECT_TYPE_TAB_CLEANER,
  type ProjectTypeTabCleaner,
} from '../../core/ports/project-type-tab-cleaner.port.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsMediaService, createEmptyReportDocument } from './reports-media.service.js';
import { ReportsQueryService } from './reports-query.service.js';
import {
  assertCanMoveReportFolder,
  assertPersonalAllShareAllowed,
  deduplicateShareRules,
} from './reports-realtime.helper.js';
import { ReportsRepository, type ReportRecord } from './reports.repository.js';

/**
 * Командный сервис модуля «Отчёты» (#1466, эпик #40):
 * создание (из шаблона/копии/Главной), правка метаданных, сохранение полотна v2
 * с оптимистичной блокировкой и чисткой фото-сирот (C7), удаление с синхронной
 * чисткой `project_types.default_tabs_json`, управление ACL (`report_shares`) и избранным.
 */
/** Максимум личных отчётов на одного сотрудника (защита от переполнения списков). */
const MAX_PERSONAL_REPORTS_PER_USER = 200;

@Injectable()
export class ReportsService {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly access: ReportsAccessService,
    private readonly media: ReportsMediaService,
    private readonly queries: ReportsQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
    @Optional()
    @Inject(PROJECT_TYPE_TAB_CLEANER)
    private readonly tabCleaner?: ProjectTypeTabCleaner,
  ) {}

  /** Создаёт новый отчёт (пустой, из шаблона/копии или копией Главной) и атомарно клонирует медиа-привязки. */
  async create(body: CreateReportBody, actor: AuthUser): Promise<ReportDetail> {
    await this.access.assertCanCreateInSection(body.section, body.projectId, actor);
    const subjects = await this.access.resolveSubjects(actor);
    const cloneSource = await this.media.resolveCloneSource(
      body.sourceReportId,
      body.copyFromHome,
      subjects,
    );

    const effectiveScopeKind = body.section === 'project' ? 'project' : body.scopeKind;
    const ownerId = body.section === 'personal' || body.section === 'shared' ? actor.id : null;
    const { created, dashboard } = await this.txRunner.run(async (tx) => {
      if (
        body.section === 'personal' &&
        typeof this.repo.countPersonalByOwnerLocked === 'function'
      ) {
        const owned = await this.repo.countPersonalByOwnerLocked(tx, actor.id);
        if (owned >= MAX_PERSONAL_REPORTS_PER_USER) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            `Достигнут лимит личных отчётов (${MAX_PERSONAL_REPORTS_PER_USER})`,
            { limit: MAX_PERSONAL_REPORTS_PER_USER },
            422,
          );
        }
      }
      if (body.folderId) {
        await this.media.assertFolderCompatible(body.folderId, body.section, ownerId, tx);
      }
      // Берём лок источника ДО чтения его документа и клонирования `report_files` (DATA #1466).
      let initialDoc = createEmptyReportDocument();
      if (cloneSource) {
        if (cloneSource.scope === 'report') await this.repo.lockReport(tx, cloneSource.ownerId);
        else if (this.repo.lockHomeMedia) await this.repo.lockHomeMedia(tx, cloneSource.ownerId);
        initialDoc = await this.media.loadDocumentForClone(cloneSource, tx);
      }
      const record = await this.repo.createReport(
        {
          section: body.section,
          scopeKind: effectiveScopeKind,
          projectId: body.section === 'project' ? (body.projectId ?? null) : null,
          portfolioId: effectiveScopeKind === 'portfolio' ? (body.portfolioId ?? null) : null,
          folderId: body.section === 'project' ? null : (body.folderId ?? null),
          ownerId,
          title: body.title.trim(),
          description: body.description?.trim() ?? '',
          icon: body.icon,
          isSystem: false,
        },
        tx,
      );
      const dash = await this.repo.upsertDashboard(tx, {
        reportId: record.id,
        schemaVersion: initialDoc.schemaVersion,
        revision: 1,
        document: initialDoc as unknown as Prisma.InputJsonValue,
        updatedBy: actor.id,
      });
      if (cloneSource) {
        await cloneReportFileBindings(
          tx,
          cloneSource.scope,
          cloneSource.ownerId,
          record.id,
          actor.id,
          extractDashboardMediaFileIds(initialDoc),
        );
      }
      let finalRecord = record;
      if (body.section === 'shared' && body.visibleToAll) {
        const shares = await this.repo.replaceShares(tx, record.id, [
          { subjectKind: 'all', subjectId: null, level: 'view' },
        ]);
        finalRecord = { ...record, shares };
      }
      await this.emitReportUpdated(tx, finalRecord, dash.revision, actor.id);
      return { created: finalRecord, dashboard: dash };
    });

    const eff = await this.access.resolveAccess(created, subjects);
    return this.media.toDetail(created, dashboard, eff, false, actor.id);
  }

  /** Обновляет метаданные отчёта (название, описание, иконка, папка, портфель). */
  async updateMeta(id: string, body: UpdateReportBody, actor: AuthUser): Promise<ReportDetail> {
    const { record, access } = await this.queries.loadVisibleReport(id, actor);
    this.access.assertCanEdit(access);
    assertCanMoveReportFolder(record, body, actor);

    const updated = await this.txRunner.run(async (tx) => {
      await this.repo.lockReport(tx, id);
      if (body.folderId !== undefined && body.folderId !== null) {
        await this.media.assertFolderCompatible(
          body.folderId,
          record.section,
          record.section === 'personal' ? record.ownerId : null,
          tx,
        );
      }
      const next = await this.repo.updateReport(
        id,
        {
          ...(body.title !== undefined ? { title: body.title.trim() } : {}),
          ...(body.description !== undefined
            ? { description: body.description?.trim() ?? '' }
            : {}),
          ...(body.icon !== undefined ? { icon: body.icon } : {}),
          ...(body.folderId !== undefined ? { folderId: body.folderId } : {}),
          ...(body.portfolioId !== undefined ? { portfolioId: body.portfolioId } : {}),
        },
        tx,
      );
      await this.emitReportUpdated(tx, next, undefined, actor.id);
      return next;
    });

    const [dashboard, favIds] = await Promise.all([
      this.repo.findDashboard('report', id),
      this.repo.favoriteReportIds(actor.id),
    ]);
    return this.media.toDetail(updated, dashboard, access, favIds.has(id), actor.id);
  }

  /** Сохраняет документ полотна отчёта с оптимистичной блокировкой ревизии и очисткой фото-сирот (C7). */
  async saveDocument(id: string, body: SaveDashboardBody, actor: AuthUser): Promise<ReportDetail> {
    const { access } = await this.queries.loadVisibleReport(id, actor);
    this.access.assertCanEdit(access);

    let orphanFileIds: string[] = [];
    const { savedDashboard, updatedReport } = await this.txRunner.run(async (tx) => {
      const lockedReport = await this.repo.lockReport(tx, id);
      if (!lockedReport) {
        throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
      }
      const lockedDash = await this.repo.lockDashboard(tx, id);
      const currentRevision = lockedDash?.revision ?? 0;
      if (currentRevision !== body.expectedRevision) {
        throw new DomainException(
          ErrorCode.REPORT_REVISION_CONFLICT,
          'Отчёт был изменён другим пользователем',
          { currentRevision },
          409,
        );
      }
      const normalized = normalizeDashboardDocument(body.document);
      const dash = await this.repo.upsertDashboard(tx, {
        reportId: id,
        schemaVersion: normalized.schemaVersion,
        revision: currentRevision + 1,
        document: normalized as unknown as Prisma.InputJsonValue,
        updatedBy: actor.id,
        existingId: lockedDash?.id,
      });
      orphanFileIds = await pruneOrphanedReportFiles(
        tx,
        'report',
        id,
        extractDashboardMediaFileIds(normalized),
      );
      const touched = await this.repo.updateReport(id, { updatedAt: new Date() }, tx);
      await this.emitReportUpdated(tx, touched, dash.revision, actor.id);
      return { savedDashboard: dash, updatedReport: touched };
    });

    if (orphanFileIds.length > 0 && this.storage) {
      await this.storage.remove(orphanFileIds).catch(() => undefined);
    }
    const favIds = await this.repo.favoriteReportIds(actor.id);
    return this.media.toDetail(updatedReport, savedDashboard, access, favIds.has(id), actor.id);
  }

  /** Удаляет отчёт, синхронно очищает `project_types.default_tabs_json` и ref-counted медиа-файлы. */
  async delete(id: string, actor: AuthUser): Promise<void> {
    const { access } = await this.queries.loadVisibleReport(id, actor);
    this.access.assertCanDelete(access);

    let orphanFileIds: string[] = [];
    await this.txRunner.run(async (tx) => {
      const locked = await this.repo.lockReport(tx, id);
      if (!locked) return;
      const current = await this.repo.findReportById(id, tx);
      if (!current) return;
      orphanFileIds = await pruneOrphanedReportFiles(tx, 'report', id, new Set(), 0);
      if (this.tabCleaner) {
        await this.tabCleaner.removeReportFromProjectTypes(id, tx, actor.id);
      }
      const routing = await this.media.buildRealtimeRouting(current, actor.id, [], tx);
      await this.repo.deleteReport(tx, id);
      await this.eventBus.emit(
        tx,
        REPORT_EVENTS.DELETED,
        { reportId: id, section: current.section, projectId: current.projectId, ...routing },
        { actorId: actor.id, aggregateType: 'report', aggregateId: id },
      );
    });

    if (orphanFileIds.length > 0 && this.storage) {
      await this.storage.remove(orphanFileIds).catch(() => undefined);
    }
  }

  /** Чтение правил доступа отчёта (`canShare`, C6 — зрители чужих правил не видят). */
  async getShares(id: string, actor: AuthUser): Promise<ReportSharesResponse> {
    const { record, access } = await this.queries.loadVisibleReport(id, actor);
    this.access.assertCanShare(access);
    return { reportId: id, rules: await this.media.hydrateShares(record.shares) };
  }

  /** Обновление правил шаринга с перечитыванием старых правил под `lockReport` (0 TOCTOU, I8). */
  async updateShares(
    id: string,
    body: UpdateReportSharesBody,
    actor: AuthUser,
  ): Promise<ReportSharesResponse> {
    const { record, access } = await this.queries.loadVisibleReport(id, actor);
    this.access.assertCanShare(access);

    const normalizedRules = deduplicateShareRules(body.rules);
    assertPersonalAllShareAllowed(record.section, normalizedRules, actor);

    const nextShares = await this.txRunner.run(async (tx) => {
      await this.repo.lockReport(tx, id);
      const current = await this.repo.findReportById(id, tx);
      if (!current) {
        throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
      }
      const saved = await this.repo.replaceShares(tx, id, normalizedRules);
      const updatedRecord: ReportRecord = { ...current, shares: saved };
      const routing = await this.media.buildRealtimeRouting(
        updatedRecord,
        actor.id,
        [],
        tx,
        current.shares,
      );
      await this.eventBus.emit(
        tx,
        REPORT_EVENTS.ACCESS_CHANGED,
        { reportId: id, section: current.section, ...routing },
        { actorId: actor.id, aggregateType: 'report', aggregateId: id },
      );
      return saved;
    });

    return { reportId: id, rules: await this.media.hydrateShares(nextShares) };
  }

  /** Добавляет или убирает отчёт из «Избранного» текущего пользователя. */
  async setFavorite(id: string, isFavorite: boolean, actor: AuthUser): Promise<void> {
    await this.queries.loadVisibleReport(id, actor);
    await this.repo.setFavorite(actor.id, id, isFavorite);
  }

  /** Отправляет событие `REPORT_EVENTS.UPDATED` с рассчитанным realtime-маршрутом. */
  private async emitReportUpdated(
    tx: Prisma.TransactionClient,
    report: ReportRecord,
    revision: number | undefined,
    actorId: string,
  ): Promise<void> {
    const routing = await this.media.buildRealtimeRouting(report, actorId, [], tx);
    await this.eventBus.emit(
      tx,
      REPORT_EVENTS.UPDATED,
      {
        reportId: report.id,
        section: report.section,
        projectId: report.projectId,
        ...(revision !== undefined ? { revision } : {}),
        ...routing,
      },
      { actorId, aggregateType: 'report', aggregateId: report.id },
    );
  }
}
