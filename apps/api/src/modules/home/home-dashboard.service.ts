import type { Readable } from 'node:stream';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  HOME_EVENTS,
  dashboardDocumentSchema,
  defaultHomeDashboardDocument,
  normalizeDashboardDocument,
  type AuthUser,
  type BiBuilderSchemaResponse,
  type DashboardResponse,
  type DashboardScope,
  type DashboardSourcesResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type ExportReportBody,
  type ReportMediaUploadResponse,
  type SaveDashboardBody,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import {
  DASHBOARD_MEDIA_MAX_FILES_PER_DOC,
  extractDashboardMediaFileIds,
  pruneOrphanedReportFiles,
  sanitizeDashboardImage,
} from '../../core/dashboard/dashboard-media.helper.js';
import { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import { HomeDashboardRepository, type DashboardRow } from './home-dashboard.repository.js';

const HOME_SCOPE: DashboardScope = 'home';
const HOME_SCOPE_ID = 'default';

/**
 * Сервис корпоративного сайта-дашборда Главной (#1201, #1466, эпик #40, ADR-0058):
 * - чтение и сохранение раскладки v2 с оптимистичной блокировкой (`409`);
 * - синхронная очистка фото-сирот в `report_files` (C7);
 * - загрузка изображений `POST /home/media` независимо от фичефлага `reports` (C10);
 * - делегирование BI-запросов, конструктора, drill-down и `.xlsx` в общий `core/dashboard`.
 */
@Injectable()
export class HomeDashboardService {
  constructor(
    private readonly repo: HomeDashboardRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly engine: DashboardQueryEngineService,
    @Optional() private readonly exporter?: DashboardExportXlsxService,
    @Optional() private readonly signedUrls?: SignedUrlService,
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
  ) {}

  /** Текущая Главная компании (если не сохранялась — системный пресет v2 с `revision: 0`). */
  async getHomeDashboard(): Promise<DashboardResponse> {
    const row = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
    if (!row) {
      return {
        scope: HOME_SCOPE,
        scopeId: HOME_SCOPE_ID,
        revision: 0,
        isDefault: true,
        updatedAt: null,
        document: defaultHomeDashboardDocument(),
      };
    }
    return this.toResponse(row, false);
  }

  /** Сохранение раскладки Главной с оптимистичной блокировкой и очисткой фото-сирот (C7). */
  async saveHomeDashboard(body: SaveDashboardBody, actor: AuthUser): Promise<DashboardResponse> {
    let orphanFileIds: string[] = [];
    try {
      const saved = await this.txRunner.run(async (tx) => {
        // Единый advisory-лок с uploadHomeMedia и copyFromHome предотвращает гонку ref-counting (DATA #1466).
        if (this.repo.lockHomeMedia) {
          await this.repo.lockHomeMedia(HOME_SCOPE_ID, tx);
        }
        const locked = await this.repo.lockRow(HOME_SCOPE, HOME_SCOPE_ID, tx);
        const currentRevision = locked?.revision ?? 0;
        if (currentRevision !== body.expectedRevision) {
          throw new DomainException(
            ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
            'Dashboard revision conflict',
            { currentRevision },
          );
        }
        const normalizedDoc = normalizeDashboardDocument(body.document);
        const docJson = normalizedDoc as unknown as Prisma.InputJsonValue;
        const row = locked
          ? await this.repo.update(
              locked.id,
              {
                schemaVersion: normalizedDoc.schemaVersion,
                revision: locked.revision + 1,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            )
          : await this.repo.create(
              {
                scope: HOME_SCOPE,
                scopeId: HOME_SCOPE_ID,
                schemaVersion: normalizedDoc.schemaVersion,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            );

        if (tx.reportFile) {
          orphanFileIds = await pruneOrphanedReportFiles(
            tx,
            'home',
            HOME_SCOPE_ID,
            extractDashboardMediaFileIds(normalizedDoc),
          );
        }

        await this.eventBus.emit(
          tx,
          HOME_EVENTS.DASHBOARD_UPDATED,
          { scope: HOME_SCOPE, scopeId: HOME_SCOPE_ID, revision: row.revision },
          { actorId: actor.id, aggregateType: 'dashboard', aggregateId: row.id },
        );
        return row;
      });

      if (orphanFileIds.length > 0 && this.storage) {
        await this.storage.remove(orphanFileIds).catch(() => undefined);
      }

      return this.toResponse(saved, false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const latest = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
        throw new DomainException(
          ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          'Dashboard revision conflict',
          { currentRevision: latest?.revision ?? 1 },
        );
      }
      throw error;
    }
  }

  /** Сброс Главной к системному шаблону v2 с инкрементом ревизии и очисткой фото-сирот. */
  async resetHomeDashboard(actor: AuthUser): Promise<DashboardResponse> {
    const preset = defaultHomeDashboardDocument();
    let orphanFileIds: string[] = [];
    try {
      const saved = await this.txRunner.run(async (tx) => {
        if (this.repo.lockHomeMedia) {
          await this.repo.lockHomeMedia(HOME_SCOPE_ID, tx);
        }
        const locked = await this.repo.lockRow(HOME_SCOPE, HOME_SCOPE_ID, tx);
        const docJson = preset as unknown as Prisma.InputJsonValue;
        const row = locked
          ? await this.repo.update(
              locked.id,
              {
                schemaVersion: preset.schemaVersion,
                revision: locked.revision + 1,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            )
          : await this.repo.create(
              {
                scope: HOME_SCOPE,
                scopeId: HOME_SCOPE_ID,
                schemaVersion: preset.schemaVersion,
                document: docJson,
                updatedBy: actor.id,
              },
              tx,
            );
        if (tx.reportFile) {
          orphanFileIds = await pruneOrphanedReportFiles(tx, 'home', HOME_SCOPE_ID, new Set(), 0);
        }
        await this.eventBus.emit(
          tx,
          HOME_EVENTS.DASHBOARD_UPDATED,
          { scope: HOME_SCOPE, scopeId: HOME_SCOPE_ID, revision: row.revision },
          { actorId: actor.id, aggregateType: 'dashboard', aggregateId: row.id },
        );
        return row;
      });
      if (orphanFileIds.length > 0 && this.storage) {
        await this.storage.remove(orphanFileIds).catch(() => undefined);
      }
      return this.toResponse(saved, true);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const latest = await this.repo.findByScope(HOME_SCOPE, HOME_SCOPE_ID);
        throw new DomainException(
          ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          'Главную успел обновить другой редактор',
          { currentRevision: latest?.revision ?? 1 },
        );
      }
      throw error;
    }
  }

  /** Загрузка изображения для медиа-виджета Главной (`home.manage`, без зависимости от флага `reports`). */
  async uploadHomeMedia(
    actor: AuthUser,
    input: { name: string; mime: string; size: number },
    content: Readable,
  ): Promise<ReportMediaUploadResponse> {
    if (!this.storage || !this.signedUrls) {
      throw new DomainException(ErrorCode.INTERNAL_ERROR, 'File storage is not configured');
    }
    const clean = await sanitizeDashboardImage(content, input);
    const saved = await this.storage.save(
      { ownerId: actor.id, name: input.name, mime: clean.mime, size: clean.size },
      clean.stream,
    );
    try {
      await this.txRunner.run(async (tx) => {
        if (this.repo.lockHomeMedia) {
          await this.repo.lockHomeMedia(HOME_SCOPE_ID, tx);
        }
        await this.repo.lockRow(HOME_SCOPE, HOME_SCOPE_ID, tx);
        const count = await tx.reportFile.count({
          where: { ownerScope: 'home', ownerId: HOME_SCOPE_ID },
        });
        if (count >= DASHBOARD_MEDIA_MAX_FILES_PER_DOC) {
          throw new DomainException(
            ErrorCode.REPORT_MEDIA_LIMIT,
            'Превышен лимит изображений на Главной',
          );
        }
        await tx.reportFile.create({
          data: {
            ownerScope: 'home',
            ownerId: HOME_SCOPE_ID,
            fileId: saved.fileId,
            uploadedById: actor.id,
          },
        });
      });
      return {
        fileId: saved.fileId,
        url: this.signedUrls.fileContentUrl(saved.fileId),
        name: input.name,
        mime: clean.mime,
        size: clean.size,
      };
    } catch (error) {
      await this.storage.remove([saved.fileId]).catch(() => undefined);
      throw error;
    }
  }

  /** Каталог доступных BI-источников, метрик и открытых каналов новостей. */
  getSources(actor: AuthUser): Promise<DashboardSourcesResponse> {
    return this.engine.getSources(actor);
  }

  /** Схема сущностей и полей для No-Code BI-конструктора. */
  getBuilderSchema(actor: AuthUser): Promise<BiBuilderSchemaResponse> {
    return this.engine.getBuilderSchema(actor);
  }

  /** Сброс кэша виджетов Главной и отчётов. */
  invalidateWidgetCache(): void {
    this.engine.invalidateWidgetCache();
  }

  /** Выполнение декларативного BI-запроса виджета от имени `actor` (I8). */
  queryWidget(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    return this.engine.queryWidget(query, actor);
  }

  /** Drill-down («Показать записи») для виджета Главной под RLS `actor`. */
  drillDownWidget(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    return this.engine.drillDownWidget(body, actor);
  }

  /** Серверная выгрузка Главной (или одного виджета) в `.xlsx` от имени `actor` (потоком при наличии `buildWorkbookStream`). */
  async exportHomeXlsx(body: ExportReportBody, actor: AuthUser): Promise<Buffer | Readable> {
    if (!this.exporter) {
      throw new DomainException(ErrorCode.INTERNAL_ERROR, 'Excel exporter is not configured');
    }
    const current = await this.getHomeDashboard();
    const input = {
      title: 'Главная страница Nodus',
      document: current.document,
      actor,
      widgetId: body.widgetId,
      period: body.period,
      customRange: body.customRange,
      globalFilters: body.filters,
      scopeContext: { kind: 'company' as const },
    };
    return typeof this.exporter.buildWorkbookStream === 'function'
      ? this.exporter.buildWorkbookStream(input)
      : this.exporter.buildWorkbook(input);
  }

  private async toResponse(row: DashboardRow, isDefault: boolean): Promise<DashboardResponse> {
    const parsed = dashboardDocumentSchema.safeParse(row.document);
    const document = parsed.success
      ? normalizeDashboardDocument(parsed.data)
      : defaultHomeDashboardDocument();
    let mediaUrls: Record<string, string> | undefined;
    if (this.signedUrls && this.repo.findBoundMediaFileIds) {
      const ids = [...extractDashboardMediaFileIds(document)];
      const bound = ids.length > 0 ? await this.repo.findBoundMediaFileIds(row.scopeId, ids) : [];
      if (bound.length > 0) {
        mediaUrls = {};
        for (const fileId of bound) mediaUrls[fileId] = this.signedUrls.fileContentUrl(fileId);
      }
    }
    return {
      scope: HOME_SCOPE,
      scopeId: row.scopeId,
      revision: row.revision,
      isDefault: isDefault || !parsed.success,
      updatedAt: row.updatedAt.toISOString(),
      document,
      ...(mediaUrls ? { mediaUrls } : {}),
    };
  }
}
