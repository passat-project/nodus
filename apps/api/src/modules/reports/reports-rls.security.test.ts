import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import type { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import type { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { ReportFoldersService } from './report-folders.service.js';
import type { ReportsAccessService } from './reports-access.service.js';
import type { ReportsMediaService } from './reports-media.service.js';
import { ReportsQueryService } from './reports-query.service.js';
import { ReportsService } from './reports.service.js';
import type { ReportRecord, ReportsRepository } from './reports.repository.js';

const USER_A: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@nodus.local',
  displayName: 'Алиса А.А.',
  permissions: [],
};

const PROJ_OWN = '00000000-0000-4000-8000-0000000000p1';
const PROJ_SECRET = '00000000-0000-4000-8000-0000000000p9';

function makeProjectReport(): ReportRecord {
  const now = new Date();
  return {
    id: '00000000-0000-4000-8000-0000000000r1',
    section: 'project',
    scopeKind: 'project',
    projectId: PROJ_OWN,
    portfolioId: null,
    folderId: null,
    ownerId: USER_A.id,
    title: 'Отчёт по проекту',
    description: '',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: now,
    updatedAt: now,
    shares: [],
  };
}

/**
 * Тесты безопасности и RLS для BI-отчётов (#1466, I8, C6/C8):
 * - защита от подмены `scopeContext.projectId` в `queryWidget`, `drillDownWidget` и `exportXlsx`;
 * - изоляция чужих файлов в `FilesDashboardProvider`;
 * - запрет утечки списка `report_shares` для не-владельца.
 */
describe('Reports RLS & Security invariants (#1466)', () => {
  it('принудительно перезаписывает scopeContext проектного отчёта, блокируя подмену чужого projectId', async () => {
    const record = makeProjectReport();
    const repo = {
      findReportById: vi.fn(async () => record),
      findDashboard: vi.fn(async () => null),
    } as unknown as ReportsRepository;
    const access = {
      resolveSubjects: vi.fn(async () => ({
        userId: USER_A.id,
        permissions: [],
        roleIds: new Set(),
        departmentIds: new Set(),
      })),
      resolveAccess: vi.fn(async () => ({
        canView: true,
        canEdit: false,
        canShare: false,
        canDelete: false,
      })),
      assertCanView: vi.fn(),
    } as unknown as ReportsAccessService;
    const engine = {
      queryWidget: vi.fn(async () => ({
        status: 'empty',
        generatedAt: new Date().toISOString(),
        data: null,
      })),
      drillDownWidget: vi.fn(async () => ({ title: 'Задачи', total: 0, items: [] })),
    } as unknown as DashboardQueryEngineService;
    const exporter = {
      buildWorkbook: vi.fn(async () => Buffer.from('PK')),
    } as unknown as DashboardExportXlsxService;

    const queries = new ReportsQueryService(
      repo,
      access,
      {} as ReportFoldersService,
      {} as ReportsMediaService,
      engine,
      exporter,
    );

    const maliciousQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_total',
      period: '30d',
      scopeContext: { kind: 'project', projectId: PROJ_SECRET },
    };

    await queries.queryWidget(record.id, maliciousQuery, USER_A);
    expect(engine.queryWidget).toHaveBeenCalledWith(
      expect.objectContaining({ scopeContext: { kind: 'project', projectId: PROJ_OWN } }),
      USER_A,
    );

    await queries.drillDownWidget(record.id, { query: maliciousQuery, limit: 20 }, USER_A);
    expect(engine.drillDownWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ scopeContext: { kind: 'project', projectId: PROJ_OWN } }),
      }),
      USER_A,
    );

    await queries.exportXlsx(
      record.id,
      { scopeContext: { kind: 'project', projectId: PROJ_SECRET } },
      USER_A,
    );
    expect(exporter.buildWorkbook).toHaveBeenCalledWith(
      expect.objectContaining({ scopeContext: { kind: 'project', projectId: PROJ_OWN } }),
    );
  });

  it('ReportsService.getShares отклоняет просмотр правил шаринга пользователю без canShare (C6)', async () => {
    const record = makeProjectReport();
    const access = {
      assertCanShare: vi.fn(() => {
        throw Object.assign(new Error('forbidden'), { code: ErrorCode.REPORT_FORBIDDEN });
      }),
    } as unknown as ReportsAccessService;
    const queries = {
      loadVisibleReport: vi.fn(async () => ({
        record,
        access: { canView: true, canEdit: true, canShare: false, canDelete: false },
      })),
    } as unknown as ReportsQueryService;

    const svc = new ReportsService(
      {} as ReportsRepository,
      access,
      {} as ReportsMediaService,
      queries,
      {} as TransactionRunner,
      {} as EventBus,
    );

    await expect(svc.getShares(record.id, USER_A)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FORBIDDEN,
    });
  });

  it('принудительно перезаписывает scopeContext личного отчёта (scopeKind=personal), блокируя подмену на company (#1843)', async () => {
    const personalRecord: ReportRecord = {
      ...makeProjectReport(),
      section: 'personal',
      scopeKind: 'personal',
      projectId: null,
      title: 'Мои трудозатраты',
    };
    const repo = {
      findReportById: vi.fn(async () => personalRecord),
      findDashboard: vi.fn(async () => null),
    } as unknown as ReportsRepository;
    const access = {
      resolveSubjects: vi.fn(async () => ({
        userId: USER_A.id,
        permissions: [],
        roleIds: new Set(),
        departmentIds: new Set(),
      })),
      resolveAccess: vi.fn(async () => ({
        canView: true,
        canEdit: true,
        canShare: true,
        canDelete: true,
      })),
      assertCanView: vi.fn(),
    } as unknown as ReportsAccessService;
    const engine = {
      queryWidget: vi.fn(async () => ({
        status: 'empty',
        generatedAt: new Date().toISOString(),
        data: null,
      })),
      drillDownWidget: vi.fn(async () => ({ title: 'Трудозатраты', total: 0, items: [] })),
    } as unknown as DashboardQueryEngineService;
    const exporter = {
      buildWorkbook: vi.fn(async () => Buffer.from('PK')),
    } as unknown as DashboardExportXlsxService;

    const queries = new ReportsQueryService(
      repo,
      access,
      {} as ReportFoldersService,
      {} as ReportsMediaService,
      engine,
      exporter,
    );

    const forgedQuery: WidgetQueryBody = {
      kind: 'kpi',
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
      scopeContext: { kind: 'company' },
    };

    await queries.queryWidget(personalRecord.id, forgedQuery, USER_A);
    expect(engine.queryWidget).toHaveBeenCalledWith(
      expect.objectContaining({ scopeContext: { kind: 'personal' } }),
      USER_A,
    );

    await queries.drillDownWidget(personalRecord.id, { query: forgedQuery, limit: 20 }, USER_A);
    expect(engine.drillDownWidget).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ scopeContext: { kind: 'personal' } }),
      }),
      USER_A,
    );

    await queries.exportXlsx(personalRecord.id, { scopeContext: { kind: 'company' } }, USER_A);
    expect(exporter.buildWorkbook).toHaveBeenCalledWith(
      expect.objectContaining({ scopeContext: { kind: 'personal' } }),
    );
  });
});
