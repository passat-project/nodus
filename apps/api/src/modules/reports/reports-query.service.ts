import type { Readable } from 'node:stream';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  dashboardDocumentSchema,
  normalizeDashboardDocument,
  type AuthUser,
  type BiBuilderSchemaResponse,
  type DashboardScopeContext,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type ExportReportBody,
  type ReportDetail,
  type ReportFolderSection,
  type ReportSection,
  type ReportSummary,
  type ReportTreeResponse,
  type ReportUsageResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  PROJECT_TYPE_TAB_CLEANER,
  type ProjectTypeTabCleaner,
} from '../../core/ports/project-type-tab-cleaner.port.js';
import { ReportFoldersService } from './report-folders.service.js';
import {
  ReportsAccessService,
  buildReportListVisibilityWhere,
  buildReportVisibilityWhere,
} from './reports-access.service.js';
import { ReportsMediaService, createEmptyReportDocument } from './reports-media.service.js';
import { ReportsPersonalSeederService } from './reports-personal-seeder.service.js';
import { ReportsRepository, type ReportRecord } from './reports.repository.js';

/**
 * Сервис чтения, BI-выполнения и выгрузки модуля «Отчёты» (#1466):
 * дерево разделов, плоские списки для пикеров, детали, привязки шаблонов,
 * выполнение виджетов, Drill-down и серверный экспорт `.xlsx`.
 */
@Injectable()
export class ReportsQueryService {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly access: ReportsAccessService,
    private readonly folders: ReportFoldersService,
    private readonly media: ReportsMediaService,
    private readonly engine: DashboardQueryEngineService,
    private readonly exporter: DashboardExportXlsxService,
    @Optional()
    @Inject(PROJECT_TYPE_TAB_CLEANER)
    private readonly tabCleaner?: ProjectTypeTabCleaner,
    @Optional()
    private readonly personalSeeder?: ReportsPersonalSeederService,
  ) {}

  /** Возвращает дерево папок и доступных отчётов для вкладки `/reports`. */
  async getTree(section: ReportFolderSection, actor: AuthUser): Promise<ReportTreeResponse> {
    if (section === 'personal' && this.personalSeeder) {
      await this.personalSeeder.ensurePersonalDefaultReports(actor.id);
    }
    const subjects = await this.access.resolveSubjects(actor);
    const favIds = await this.repo.favoriteReportIds(actor.id);
    const folderWhere =
      section === 'personal' ? { section, ownerId: actor.id } : { section, ownerId: null };
    const [folderRows, sectionReports] = await Promise.all([
      this.repo.listFolders(folderWhere),
      this.repo.listReports(buildReportVisibilityWhere(section, subjects)),
    ]);

    const visibleReports: ReportSummary[] = [];
    const sharedWithMe: ReportSummary[] = [];
    for (const report of sectionReports) {
      const eff = await this.access.resolveAccess(report, subjects);
      if (!eff.canView) continue;
      const dto = this.media.toSummary(report, eff, favIds.has(report.id), actor.id);
      if (section === 'personal' && report.ownerId !== actor.id) {
        sharedWithMe.push(dto);
      } else {
        visibleReports.push(dto);
      }
    }

    const favorites: ReportSummary[] = [];
    if (section === 'personal' && favIds.size > 0) {
      const favRows = await this.repo.findReportsByIds([...favIds]);
      const favProjCache = await this.access.preloadProjectAccess(favRows, subjects);
      for (const report of favRows) {
        const eff = await this.access.resolveAccess(report, subjects, favProjCache);
        if (!eff.canView) continue;
        favorites.push(this.media.toSummary(report, eff, true, actor.id));
      }
    }

    const canManageGlobal =
      actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) ||
      actor.permissions.includes(Permission.REPORTS_MANAGE_ALL);
    const canManageSection = section === 'personal' || canManageGlobal;

    return {
      section,
      folders: folderRows.map((f) => this.folders.toDto(f, this.folders.canManageFolder(f, actor))),
      reports: visibleReports,
      favorites,
      sharedWithMe,
      canCreateFolder: canManageSection,
      canCreateReport: canManageSection,
    };
  }

  /** Плоский список доступных отчётов/шаблонов для пикеров: ACL-фильтр применяется в SQL ДО `take`. */
  async list(
    query: { section?: ReportSection; scopeKind?: string; projectId?: string },
    actor: AuthUser,
  ): Promise<{ items: ReportSummary[] }> {
    const subjects = await this.access.resolveSubjects(actor);
    const needsProjects = !query.section || query.section === 'project';
    const [favIds, visibleProjectIds] = await Promise.all([
      this.repo.favoriteReportIds(actor.id),
      needsProjects && typeof this.access.visibleProjectIdsFor === 'function'
        ? this.access.visibleProjectIdsFor(actor, query.projectId)
        : Promise.resolve<string[] | undefined>(undefined),
    ]);
    const where = buildReportListVisibilityWhere(subjects, {
      ...query,
      ...(visibleProjectIds !== undefined ? { visibleProjectIds } : {}),
    });
    const rows = await this.repo.listReports(where);
    const projCache = await this.access.preloadProjectAccess(rows, subjects);
    const items: ReportSummary[] = [];
    for (const report of rows) {
      const eff = await this.access.resolveAccess(report, subjects, projCache);
      if (!eff.canView) continue;
      items.push(this.media.toSummary(report, eff, favIds.has(report.id), actor.id));
    }
    return { items };
  }

  /** Чтение полной карточки отчёта вместе с документом v2 (невидимый → 404). */
  async getDetail(id: string, actor: AuthUser): Promise<ReportDetail> {
    const { record, access } = await this.loadVisibleReport(id, actor);
    const [dashboard, favIds] = await Promise.all([
      this.repo.findDashboard('report', record.id),
      this.repo.favoriteReportIds(actor.id),
    ]);
    return this.media.toDetail(record, dashboard, access, favIds.has(record.id), actor.id);
  }

  /** Типы проектов, в которых закреплён шаблон отчёта (`GET /reports/:id/usage`). */
  async getUsage(id: string, actor: AuthUser): Promise<ReportUsageResponse> {
    const { access } = await this.loadVisibleReport(id, actor);
    this.access.assertCanEdit(access);
    const projectTypes = this.tabCleaner ? await this.tabCleaner.findTypesUsingReport(id) : [];
    return { reportId: id, projectTypes };
  }

  /** Схема сущностей и полей конструктора для раздела «Отчёты». */
  getBuilderSchema(actor: AuthUser): Promise<BiBuilderSchemaResponse> {
    return this.engine.getBuilderSchema(actor);
  }

  /** Выполняет запрос виджета в контексте отчёта (принудительный `scopeContext` для проектного отчёта, I8). */
  async queryWidget(
    id: string,
    body: WidgetQueryBody,
    actor: AuthUser,
  ): Promise<WidgetQueryResult> {
    const { record } = await this.loadVisibleReport(id, actor);
    const scoped = applyReportScopeToQuery(record, body);
    return this.engine.queryWidget(scoped, actor);
  }

  /** Drill-down («Показать записи») в контексте отчёта под RLS `actor`. */
  async drillDownWidget(
    id: string,
    body: DrilldownQueryBody,
    actor: AuthUser,
  ): Promise<DrilldownResponse> {
    const { record } = await this.loadVisibleReport(id, actor);
    const scopedQuery = applyReportScopeToQuery(record, body.query);
    return this.engine.drillDownWidget({ ...body, query: scopedQuery }, actor);
  }

  /** Серверная выгрузка отчёта (или одного виджета) в `.xlsx` потоком от имени `actor`. */
  async exportXlsx(
    id: string,
    body: ExportReportBody,
    actor: AuthUser,
  ): Promise<{ payload: Buffer | Readable; title: string }> {
    const { record } = await this.loadVisibleReport(id, actor);
    const dash = await this.repo.findDashboard('report', id);
    const parsed = dash ? dashboardDocumentSchema.safeParse(dash.document) : null;
    const document =
      parsed && parsed.success
        ? normalizeDashboardDocument(parsed.data)
        : createEmptyReportDocument();
    const scopeContext = resolveEffectiveScope(record, body.scopeContext);
    const exportParams = {
      title: record.title,
      document,
      actor,
      widgetId: body.widgetId,
      period: body.period,
      customRange: body.customRange,
      globalFilters: body.filters,
      scopeContext,
    };
    const payload =
      typeof this.exporter.buildWorkbookStream === 'function'
        ? await this.exporter.buildWorkbookStream(exportParams)
        : await this.exporter.buildWorkbook(exportParams);
    return { payload, title: record.title };
  }

  /** Проверяет существование и право просмотра отчёта (иначе 404 без оракула). */
  async loadVisibleReport(id: string, actor: AuthUser) {
    const record = await this.repo.findReportById(id);
    if (!record) {
      throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
    }
    const subjects = await this.access.resolveSubjects(actor);
    const eff = await this.access.resolveAccess(record, subjects);
    this.access.assertCanView(eff);
    return { record, access: eff };
  }
}

/** Подставляет эффективный `scopeContext` отчёта в `WidgetQueryBody` (если виджет поддерживает рамку). */
function applyReportScopeToQuery(report: ReportRecord, query: WidgetQueryBody): WidgetQueryBody {
  if (query.kind === 'news_feed' || query.kind === 'birthdays' || query.kind === 'calendar_today')
    return query;
  const scopeContext = resolveEffectiveScope(report, query.scopeContext);
  return { ...query, scopeContext };
}

/** Принудительно фиксирует `scopeContext` проектного и личного отчёта (клиент не может подменить рамку, I8). */
function resolveEffectiveScope(
  report: ReportRecord,
  requested: DashboardScopeContext | undefined,
): DashboardScopeContext {
  if (report.section === 'project' && report.projectId) {
    return { kind: 'project', projectId: report.projectId };
  }
  if (report.scopeKind === 'personal') {
    return { kind: 'personal' };
  }
  if (requested) return requested;
  if (report.scopeKind === 'portfolio' && report.portfolioId) {
    return { kind: 'portfolio', portfolioId: report.portfolioId };
  }
  return { kind: 'company' };
}
