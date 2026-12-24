import { describe, expect, it, vi } from 'vitest';
import { Permission, defaultHomeDashboardDocument, type AuthUser } from '@nodus/contracts';

import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import type { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import type { ReportFoldersService } from './report-folders.service.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsMediaService } from './reports-media.service.js';
import { ReportsQueryService } from './reports-query.service.js';
import type { ReportRecord, ReportsRepository } from './reports.repository.js';

const OWNER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@nodus.local',
  displayName: 'Владелец',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

const PEER: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'peer@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const REPORT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeReport(overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: REPORT_ID,
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: OWNER.id,
    title: 'Сводка компании',
    description: 'Описание',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    shares: [],
    ...overrides,
  };
}

describe('ReportsQueryService: дерево, списки, scopeContext, drilldown и экспорт (#1466)', () => {
  const roles = {
    effectiveRoleIds: vi.fn().mockResolvedValue([]),
    roleRefs: vi.fn().mockResolvedValue([]),
  };
  const org = {
    departmentAncestorIds: vi.fn().mockResolvedValue([]),
    departmentRefs: vi.fn().mockResolvedValue([]),
  };
  const profiles = {
    findRefs: vi.fn().mockResolvedValue([]),
    findIdsByDepartment: vi.fn().mockResolvedValue([]),
    listActiveIds: vi.fn().mockResolvedValue([]),
  };
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?exp=1&sig=ok`),
  } as unknown as SignedUrlService;

  it('getTree возвращает папки, отчёты, избранное и sharedWithMe для personal', async () => {
    const ownPersonal = makeReport({ id: 'p-own', section: 'personal', ownerId: OWNER.id });
    const sharedPersonal = makeReport({
      id: 'p-peer',
      section: 'personal',
      ownerId: PEER.id,
      shares: [
        {
          id: 's1',
          reportId: 'p-peer',
          subjectKind: 'user',
          subjectId: OWNER.id,
          level: 'view',
          createdAt: new Date(),
        },
      ],
    });
    const repo = {
      favoriteReportIds: vi.fn().mockResolvedValue(new Set(['p-peer'])),
      listFolders: vi.fn().mockResolvedValue([
        {
          id: 'f-1',
          section: 'personal',
          parentId: null,
          ownerId: OWNER.id,
          name: 'Папка',
          sortOrder: 0,
        },
      ]),
      listReports: vi.fn().mockResolvedValue([ownPersonal, sharedPersonal]),
      findReportsByIds: vi.fn().mockResolvedValue([sharedPersonal]),
    } as unknown as ReportsRepository;
    const access = new ReportsAccessService(roles as never, org as never);
    const folders = {
      canManageFolder: vi.fn().mockReturnValue(true),
      toDto: vi.fn((f: { id: string; name: string }, canManage: boolean) => ({
        id: f.id,
        section: 'personal',
        parentId: null,
        name: f.name,
        sortOrder: 0,
        canManage,
      })),
    } as unknown as ReportFoldersService;
    const media = new ReportsMediaService(
      repo,
      access,
      {} as never,
      profiles as never,
      org as never,
      roles as never,
      signedUrls,
    );
    const q = new ReportsQueryService(repo, access, folders, media, {} as never, {} as never);

    const tree = await q.getTree('personal', OWNER);
    expect(tree.reports).toHaveLength(1);
    expect(tree.sharedWithMe).toHaveLength(1);
    expect(tree.favorites).toHaveLength(1);
    expect(tree.canCreateFolder).toBe(true);
  });

  it('queryWidget и drillDownWidget принудительно фиксируют scopeContext проектного отчёта (I8)', async () => {
    const projectReport = makeReport({
      section: 'project',
      scopeKind: 'project',
      projectId: PROJECT_ID,
    });
    const repo = {
      findReportById: vi.fn().mockResolvedValue(projectReport),
      findDashboard: vi
        .fn()
        .mockResolvedValue({ revision: 2, document: defaultHomeDashboardDocument() }),
      favoriteReportIds: vi.fn().mockResolvedValue(new Set()),
      findBoundMediaFileIds: vi.fn().mockResolvedValue([]),
      listReports: vi.fn().mockResolvedValue([projectReport]),
    } as unknown as ReportsRepository;
    const projectReader = {
      refsFor: vi.fn().mockResolvedValue([{ id: PROJECT_ID, name: 'Проект' }]),
      freshViewScopeFor: vi
        .fn()
        .mockResolvedValue({ visibleProjectIds: [PROJECT_ID], hiddenProjectIds: [] }),
      projectTaskRights: vi.fn().mockResolvedValue({ supervisor: true }),
      rolesIn: vi.fn().mockResolvedValue({ [PROJECT_ID]: ['manager'] }),
    };
    const access = new ReportsAccessService(roles as never, org as never, projectReader as never);
    const media = new ReportsMediaService(
      repo,
      access,
      {} as never,
      profiles as never,
      org as never,
      roles as never,
      signedUrls,
    );
    const engine = {
      queryWidget: vi.fn().mockResolvedValue({ status: 'ok', generatedAt: '', data: null }),
      drillDownWidget: vi.fn().mockResolvedValue({ title: 'Задачи', items: [], total: 0 }),
      getBuilderSchema: vi.fn().mockResolvedValue({ entities: [], registries: [] }),
    } as unknown as DashboardQueryEngineService;
    const exporter = {
      buildWorkbook: vi.fn().mockResolvedValue(Buffer.from('xlsx')),
    } as unknown as DashboardExportXlsxService;
    const tabCleaner = {
      findTypesUsingReport: vi.fn().mockResolvedValue([{ id: 'pt-1', name: 'Договор' }]),
      removeReportFromProjectTypes: vi.fn().mockResolvedValue([]),
    };
    const q = new ReportsQueryService(
      repo,
      access,
      {} as never,
      media,
      engine,
      exporter,
      tabCleaner,
    );

    await q.queryWidget(
      REPORT_ID,
      {
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_total',
        period: '30d',
        scopeContext: { kind: 'project', projectId: '99999999-9999-4999-8999-999999999999' },
      },
      OWNER,
    );
    expect(engine.queryWidget).toHaveBeenCalledWith(
      expect.objectContaining({ scopeContext: { kind: 'project', projectId: PROJECT_ID } }),
      OWNER,
    );

    await q.drillDownWidget(
      REPORT_ID,
      { query: { kind: 'kpi', source: 'tasks', metric: 'tasks_total', period: '30d' }, limit: 20 },
      OWNER,
    );
    expect(engine.drillDownWidget).toHaveBeenCalled();

    const usage = await q.getUsage(REPORT_ID, OWNER);
    expect(usage.projectTypes).toHaveLength(1);

    const exported = await q.exportXlsx(REPORT_ID, { period: '30d' }, OWNER);
    expect(Buffer.isBuffer(exported.payload) && exported.payload.byteLength).toBeGreaterThan(0);

    const listed = await q.list({ section: 'project' }, OWNER);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.canEdit).toBe(true);
    // preloadProjectAccess должен использовать батчевый rolesIn вместо N+1 projectTaskRights.
    expect(projectReader.rolesIn).toHaveBeenCalledWith(OWNER.id, [PROJECT_ID]);
    expect(await q.getDetail(REPORT_ID, OWNER)).toMatchObject({ id: REPORT_ID, revision: 2 });
  });
});
