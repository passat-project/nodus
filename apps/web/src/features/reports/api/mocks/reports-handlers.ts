import {
  ErrorCode,
  createReportBodySchema,
  defaultHomeDashboardDocument,
  drilldownQueryBodySchema,
  normalizeDashboardDocument,
  saveDashboardBodySchema,
  updateReportBodySchema,
  widgetQueryBodySchema,
  type DashboardDocumentV2,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import {
  buildMockBuilderSchema,
  buildMockDrilldown,
  buildMockWidgetResult,
} from '../../../../shared/mocks/data/bi-mock-engine.js';
import {
  computeReportAccess,
  currentReportActor,
  getMockReportsState,
  reportsFolderShareHandlers,
  resetMockReports,
  toReportDetail,
  toReportSummary,
} from './reports-folder-share-handlers.js';
import { mockReportError } from './reports-mock-docs.js';
import { DEMO_CORP_PHOTO_1, DEMO_REPORT_IDS, type MockReportRecord } from './reports-mock-seed.js';

export { DEMO_REPORT_IDS, resetMockReports };

/** MSW-хендлеры модуля «Отчёты» (#1466): CRUD отчётов, BI-запросы, медиа, `.xlsx`, папки и шаринг. */
export const reportsHandlers = [
  // Буквальный /tree должен обрабатываться до /:id, в том числе при прогреве других разделов.
  ...reportsFolderShareHandlers,
  http.get('/api/v1/reports/builder/schema', () => HttpResponse.json(buildMockBuilderSchema())),

  http.get('/api/v1/reports', ({ request }) => {
    const state = getMockReportsState();
    const url = new URL(request.url);
    const section = url.searchParams.get('section');
    const scopeKind = url.searchParams.get('scopeKind');
    const projectId = url.searchParams.get('projectId');
    const items = state.reports
      .filter((r) => {
        if (!computeReportAccess(r).canView) return false;
        if (section && r.base.section !== section) return false;
        if (scopeKind && r.base.scopeKind !== scopeKind) return false;
        if (projectId && r.base.projectId !== projectId) return false;
        return true;
      })
      .map(toReportSummary);
    return HttpResponse.json({ items });
  }),

  http.post('/api/v1/reports', async ({ request }) => {
    const state = getMockReportsState();
    const parsed = createReportBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректные данные отчёта', 400);
    }
    const actor = currentReportActor();
    if (
      (parsed.data.section === 'shared' || parsed.data.section === 'templates') &&
      !actor.canManageShared
    ) {
      return mockReportError(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет права на создание общих отчётов',
        403,
      );
    }
    let doc: DashboardDocumentV2 = {
      schemaVersion: 2,
      layoutSettings: { widthMode: 'standard' },
      defaults: { period: '30d' },
      globalFilters: [],
      pages: [{ id: 'main', title: 'Основная', widgets: [] }],
    };
    if (parsed.data.copyFromHome) {
      doc = structuredClone(defaultHomeDashboardDocument());
    } else if (parsed.data.sourceReportId) {
      const src = state.reports.find((r) => r.base.id === parsed.data.sourceReportId);
      if (src) doc = structuredClone(src.document);
    }
    const record: MockReportRecord = {
      base: {
        id: crypto.randomUUID(),
        section: parsed.data.section,
        scopeKind: parsed.data.scopeKind,
        projectId: parsed.data.projectId ?? null,
        portfolioId: parsed.data.portfolioId ?? null,
        folderId: parsed.data.folderId ?? null,
        ownerId: actor.id,
        title: parsed.data.title.trim(),
        description: parsed.data.description ?? null,
        icon: parsed.data.icon ?? 'chart',
        isSystem: false,
        updatedAt: new Date().toISOString(),
      },
      revision: 1,
      document: doc,
      shares:
        parsed.data.section === 'shared' && parsed.data.visibleToAll
          ? [{ subjectKind: 'all', subjectId: null, level: 'view' }]
          : [],
    };
    state.reports = [...state.reports, record];
    return HttpResponse.json(toReportDetail(record), { status: 201 });
  }),

  http.get('/api/v1/reports/:id/usage', ({ params }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    const projectTypes =
      rec.base.id === DEMO_REPORT_IDS.tplContract
        ? [
            {
              id: '00000000-0000-4000-8000-00000000pt01',
              name: 'Договор проектирования (стадии С+А)',
            },
            { id: '00000000-0000-4000-8000-00000000pt02', name: 'Авторский надзор' },
          ]
        : [];
    return HttpResponse.json({ reportId: rec.base.id, projectTypes });
  }),

  http.get('/api/v1/reports/:id', ({ params }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canView) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    return HttpResponse.json(toReportDetail(rec));
  }),

  http.patch('/api/v1/reports/:id', async ({ params, request }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canEdit) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Нет права на изменение отчёта', 403);
    }
    const parsed = updateReportBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректные поля отчёта', 400);
    }
    rec.base = {
      ...rec.base,
      ...(parsed.data.title !== undefined ? { title: parsed.data.title.trim() } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      ...(parsed.data.folderId !== undefined ? { folderId: parsed.data.folderId } : {}),
      ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
      ...(parsed.data.portfolioId !== undefined ? { portfolioId: parsed.data.portfolioId } : {}),
      updatedAt: new Date().toISOString(),
    };
    return HttpResponse.json(toReportDetail(rec));
  }),

  http.put('/api/v1/reports/:id/document', async ({ params, request }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canEdit) {
      return mockReportError(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет права на редактирование полотна',
        403,
      );
    }
    const parsed = saveDashboardBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректный документ отчёта', 400);
    }
    if (parsed.data.expectedRevision !== rec.revision) {
      return mockReportError(
        ErrorCode.REPORT_REVISION_CONFLICT,
        'Отчёт успел обновить другой сотрудник',
        409,
      );
    }
    rec.revision += 1;
    rec.document = normalizeDashboardDocument(parsed.data.document);
    rec.base.updatedAt = new Date().toISOString();
    return HttpResponse.json(toReportDetail(rec));
  }),

  http.delete('/api/v1/reports/:id', ({ params }) => {
    const state = getMockReportsState();
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    if (!computeReportAccess(rec).canDelete) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Нет права на удаление отчёта', 403);
    }
    state.reports = state.reports.filter((r) => r.base.id !== rec.base.id);
    state.favorites.delete(rec.base.id);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/reports/:id/widgets/query', async ({ params, request }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canView) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    const parsed = widgetQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректный запрос виджета', 400);
    }
    return HttpResponse.json(buildMockWidgetResult(parsed.data));
  }),

  http.post('/api/v1/reports/:id/widgets/drilldown', async ({ params, request }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canView) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    const parsed = drilldownQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректный drill-down запрос', 400);
    }
    return HttpResponse.json(buildMockDrilldown(parsed.data));
  }),

  http.post('/api/v1/reports/:id/media', ({ params }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canEdit) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Нет права на загрузку фото', 403);
    }
    return HttpResponse.json({
      fileId: crypto.randomUUID(),
      url: DEMO_CORP_PHOTO_1,
      name: 'photo.png',
      mime: 'image/png',
      size: 1024,
    });
  }),

  http.post('/api/v1/reports/:id/export.xlsx', ({ params }) => {
    const rec = getMockReportsState().reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canView) {
      return mockReportError(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', 404);
    }
    const mockBytes = new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0]);
    return new HttpResponse(mockBytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': "attachment; filename*=UTF-8''report.xlsx",
      },
    });
  }),
];
