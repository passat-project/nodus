import {
  ErrorCode,
  Permission,
  createReportBodySchema,
  createReportFolderBodySchema,
  defaultHomeDashboardDocument,
  drilldownQueryBodySchema,
  normalizeDashboardDocument,
  saveDashboardBodySchema,
  updateReportBodySchema,
  updateReportFolderBodySchema,
  updateReportSharesBodySchema,
  widgetQueryBodySchema,
  type DashboardDocumentV2,
  type ReportDetail,
  type ReportFolder,
  type ReportFolderSection,
  type ReportSummary,
  type ReportTreeResponse,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  buildMockBuilderSchema,
  buildMockDrilldown,
  buildMockWidgetResult,
} from '../../../../shared/mocks/data/bi-mock-engine.js';
import { userIds } from '../../../../shared/mocks/data/users.js';
import {
  DEMO_CORP_PHOTO_1,
  DEMO_REPORT_IDS,
  buildInitialMockReportsState,
  type MockFolderRecord,
  type MockReportRecord,
} from './reports-mock-seed.js';

export { DEMO_REPORT_IDS };

let state = buildInitialMockReportsState();

/** Сброс мок-состояния раздела «Отчёты» между тестами. */
export function resetMockReports(): void {
  state = buildInitialMockReportsState();
}

function currentActor() {
  const user = useAuthStore.getState().user;
  const perms = user?.permissions ?? [];
  return {
    id: user?.id ?? userIds.klimovich,
    canManageShared:
      perms.includes(Permission.REPORTS_MANAGE_SHARED) ||
      perms.includes(Permission.REPORTS_MANAGE_ALL),
    canManageAll: perms.includes(Permission.REPORTS_MANAGE_ALL),
  };
}

function computeAccess(rec: MockReportRecord) {
  const actor = currentActor();
  const isOwner = rec.base.ownerId === actor.id;
  if (rec.base.section === 'personal') {
    const share = rec.shares.find((s) => s.subjectKind === 'user' && s.subjectId === actor.id);
    return {
      canView: isOwner || Boolean(share),
      canEdit: isOwner || share?.level === 'edit',
      canDelete: isOwner,
      canShare: isOwner,
    };
  }
  if (rec.base.section === 'templates') {
    const canEdit = actor.canManageAll || (actor.canManageShared && isOwner);
    return { canView: true, canEdit, canDelete: canEdit, canShare: false };
  }
  if (rec.base.section === 'project') {
    return { canView: true, canEdit: true, canDelete: true, canShare: false };
  }
  const hasAllView = rec.shares.some((s) => s.subjectKind === 'all');
  const userShare = rec.shares.find((s) => s.subjectKind === 'user' && s.subjectId === actor.id);
  const canView = isOwner || actor.canManageAll || hasAllView || Boolean(userShare);
  const canEdit =
    actor.canManageAll || (isOwner && actor.canManageShared) || userShare?.level === 'edit';
  const canShare = actor.canManageAll || (isOwner && actor.canManageShared);
  return { canView, canEdit, canDelete: canShare, canShare };
}

function toSummary(rec: MockReportRecord): ReportSummary {
  const actor = currentActor();
  const access = computeAccess(rec);
  return {
    ...rec.base,
    isFavorite: state.favorites.has(rec.base.id),
    sharedWithMe: rec.base.section === 'personal' && rec.base.ownerId !== actor.id,
    canEdit: access.canEdit,
    canShare: access.canShare,
    canDelete: access.canDelete,
  };
}

function toDetail(rec: MockReportRecord): ReportDetail {
  return { ...toSummary(rec), revision: rec.revision, document: rec.document };
}

function toFolderDto(folder: MockFolderRecord): ReportFolder {
  const actor = currentActor();
  return {
    id: folder.id,
    section: folder.section,
    parentId: folder.parentId,
    name: folder.name,
    sortOrder: folder.sortOrder,
    canManage: folder.section === 'personal' ? folder.ownerId === actor.id : actor.canManageShared,
  };
}

/** MSW-хендлеры модуля «Отчёты» (#1466): дерево, CRUD, шаринг, Query Builder, Drill-down, медиа, `.xlsx`. */
export const reportsHandlers = [
  http.get('/api/v1/reports/builder/schema', () => HttpResponse.json(buildMockBuilderSchema())),

  http.get('/api/v1/reports/tree', ({ request }) => {
    const url = new URL(request.url);
    const section = (url.searchParams.get('section') ?? 'shared') as ReportFolderSection;
    const actor = currentActor();
    const visibleReports = state.reports
      .filter((r) => r.base.section === section && computeAccess(r).canView)
      .map(toSummary);
    const visibleFolders = state.folders
      .filter((f) => f.section === section && (section !== 'personal' || f.ownerId === actor.id))
      .map(toFolderDto);
    const canCreate = section === 'personal' ? true : actor.canManageShared;

    const body: ReportTreeResponse = {
      section,
      folders: visibleFolders,
      reports: visibleReports,
      favorites: visibleReports.filter((r) => r.isFavorite),
      sharedWithMe: section === 'personal' ? visibleReports.filter((r) => r.sharedWithMe) : [],
      canCreateFolder: canCreate,
      canCreateReport: canCreate,
    };
    return HttpResponse.json(body);
  }),

  http.get('/api/v1/reports', ({ request }) => {
    const url = new URL(request.url);
    const section = url.searchParams.get('section');
    const scopeKind = url.searchParams.get('scopeKind');
    const projectId = url.searchParams.get('projectId');
    const items = state.reports
      .filter((r) => {
        if (!computeAccess(r).canView) return false;
        if (section && r.base.section !== section) return false;
        if (scopeKind && r.base.scopeKind !== scopeKind) return false;
        if (projectId && r.base.projectId !== projectId) return false;
        return true;
      })
      .map(toSummary);
    return HttpResponse.json({ items });
  }),

  http.post('/api/v1/reports/folders', async ({ request }) => {
    const parsed = createReportFolderBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректные данные папки' },
        { status: 400 },
      );
    }
    const actor = currentActor();
    if (parsed.data.section !== 'personal' && !actor.canManageShared) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права создавать папки' },
        { status: 403 },
      );
    }
    const duplicate = state.folders.some(
      (f) =>
        f.section === parsed.data.section &&
        (f.parentId ?? null) === (parsed.data.parentId ?? null) &&
        f.name.trim().toLowerCase() === parsed.data.name.trim().toLowerCase(),
    );
    if (duplicate) {
      return HttpResponse.json(
        {
          code: ErrorCode.REPORT_FOLDER_NAME_TAKEN,
          message: 'Папка с таким названием уже существует',
        },
        { status: 409 },
      );
    }
    const created: MockFolderRecord = {
      id: crypto.randomUUID(),
      section: parsed.data.section,
      ownerId: parsed.data.section === 'personal' ? actor.id : null,
      parentId: parsed.data.parentId ?? null,
      name: parsed.data.name.trim(),
      sortOrder: state.folders.length,
    };
    state.folders = [...state.folders, created];
    return HttpResponse.json(toFolderDto(created), { status: 201 });
  }),

  http.patch('/api/v1/reports/folders/:id', async ({ params, request }) => {
    const parsed = updateReportFolderBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректные данные папки' },
        { status: 400 },
      );
    }
    const idx = state.folders.findIndex((f) => f.id === params.id);
    if (idx === -1) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FOLDER_NOT_FOUND, message: 'Папка не найдена' },
        { status: 404 },
      );
    }
    const next: MockFolderRecord = {
      ...state.folders[idx]!,
      ...(parsed.data.name !== undefined ? { name: parsed.data.name.trim() } : {}),
      ...(parsed.data.parentId !== undefined ? { parentId: parsed.data.parentId } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
    };
    state.folders = state.folders.map((f, i) => (i === idx ? next : f));
    return HttpResponse.json(toFolderDto(next));
  }),

  http.delete('/api/v1/reports/folders/:id', ({ params }) => {
    const target = state.folders.find((f) => f.id === params.id);
    if (!target) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FOLDER_NOT_FOUND, message: 'Папка не найдена' },
        { status: 404 },
      );
    }
    state.folders = state.folders
      .filter((f) => f.id !== target.id)
      .map((f) => (f.parentId === target.id ? { ...f, parentId: target.parentId } : f));
    state.reports = state.reports.map((r) =>
      r.base.folderId === target.id ? { ...r, base: { ...r.base, folderId: target.parentId } } : r,
    );
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/reports', async ({ request }) => {
    const parsed = createReportBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректные данные отчёта' },
        { status: 400 },
      );
    }
    const actor = currentActor();
    if (
      (parsed.data.section === 'shared' || parsed.data.section === 'templates') &&
      !actor.canManageShared
    ) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права на создание общих отчётов' },
        { status: 403 },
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
    return HttpResponse.json(toDetail(record), { status: 201 });
  }),

  http.get('/api/v1/reports/:id/usage', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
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

  http.get('/api/v1/reports/:id/shares', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canShare) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Доступ запрещён' },
        { status: 403 },
      );
    }
    return HttpResponse.json({ reportId: rec.base.id, rules: rec.shares });
  }),

  http.put('/api/v1/reports/:id/shares', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canShare) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Доступ запрещён' },
        { status: 403 },
      );
    }
    const parsed = updateReportSharesBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректные правила доступа' },
        { status: 400 },
      );
    }
    rec.shares = parsed.data.rules;
    return HttpResponse.json({ reportId: rec.base.id, rules: rec.shares });
  }),

  http.post('/api/v1/reports/:id/favorite', ({ params }) => {
    state.favorites.add(String(params.id));
    return new HttpResponse(null, { status: 204 });
  }),

  http.delete('/api/v1/reports/:id/favorite', ({ params }) => {
    state.favorites.delete(String(params.id));
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/v1/reports/:id', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canView) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
    }
    return HttpResponse.json(toDetail(rec));
  }),

  http.patch('/api/v1/reports/:id', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canEdit) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права на изменение отчёта' },
        { status: 403 },
      );
    }
    const parsed = updateReportBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректные поля отчёта' },
        { status: 400 },
      );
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
    return HttpResponse.json(toDetail(rec));
  }),

  http.put('/api/v1/reports/:id/document', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canEdit) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права на редактирование полотна' },
        { status: 403 },
      );
    }
    const parsed = saveDashboardBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный документ отчёта' },
        { status: 400 },
      );
    }
    if (parsed.data.expectedRevision !== rec.revision) {
      return HttpResponse.json(
        {
          code: ErrorCode.REPORT_REVISION_CONFLICT,
          message: 'Отчёт успел обновить другой сотрудник',
        },
        { status: 409 },
      );
    }
    rec.revision += 1;
    rec.document = normalizeDashboardDocument(parsed.data.document);
    rec.base.updatedAt = new Date().toISOString();
    return HttpResponse.json(toDetail(rec));
  }),

  http.delete('/api/v1/reports/:id', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
    }
    if (!computeAccess(rec).canDelete) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права на удаление отчёта' },
        { status: 403 },
      );
    }
    state.reports = state.reports.filter((r) => r.base.id !== rec.base.id);
    state.favorites.delete(rec.base.id);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/reports/:id/widgets/query', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canView) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
    }
    const parsed = widgetQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный запрос виджета' },
        { status: 400 },
      );
    }
    return HttpResponse.json(buildMockWidgetResult(parsed.data));
  }),

  http.post('/api/v1/reports/:id/widgets/drilldown', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canView) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
    }
    const parsed = drilldownQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный drill-down запрос' },
        { status: 400 },
      );
    }
    return HttpResponse.json(buildMockDrilldown(parsed.data));
  }),

  http.post('/api/v1/reports/:id/media', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canEdit) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_FORBIDDEN, message: 'Нет права на загрузку фото' },
        { status: 403 },
      );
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
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeAccess(rec).canView) {
      return HttpResponse.json(
        { code: ErrorCode.REPORT_NOT_FOUND, message: 'Отчёт не найден' },
        { status: 404 },
      );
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
