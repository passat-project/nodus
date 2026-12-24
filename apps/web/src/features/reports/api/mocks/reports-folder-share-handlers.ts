import {
  ErrorCode,
  Permission,
  createReportFolderBodySchema,
  updateReportFolderBodySchema,
  updateReportSharesBodySchema,
  type ReportDetail,
  type ReportFolder,
  type ReportFolderSection,
  type ReportSummary,
  type ReportTreeResponse,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { userIds } from '../../../../shared/mocks/data/users.js';
import { mockReportError } from './reports-mock-docs.js';
import {
  buildInitialMockReportsState,
  type MockFolderRecord,
  type MockReportRecord,
} from './reports-mock-seed.js';

let state = buildInitialMockReportsState();

/** Возвращает текущее изменяемое состояние моков раздела «Отчёты». */
export function getMockReportsState() {
  return state;
}

/** Сброс мок-состояния раздела «Отчёты» между тестами. */
export function resetMockReports(): void {
  state = buildInitialMockReportsState();
}

/** Возвращает данные и права текущего мок-пользователя. */
export function currentReportActor() {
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

/** Вычисляет эффективные права доступа к мок-отчёту для текущего пользователя. */
export function computeReportAccess(rec: MockReportRecord) {
  const actor = currentReportActor();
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

/** Преобразует запись отчёта в краткое DTO списка и дерева. */
export function toReportSummary(rec: MockReportRecord): ReportSummary {
  const actor = currentReportActor();
  const access = computeReportAccess(rec);
  return {
    ...rec.base,
    isFavorite: state.favorites.has(rec.base.id),
    sharedWithMe: rec.base.section === 'personal' && rec.base.ownerId !== actor.id,
    canEdit: access.canEdit,
    canShare: access.canShare,
    canDelete: access.canDelete,
    ...(access.canShare ? { sharesCount: rec.shares.length } : {}),
  };
}

/** Преобразует запись отчёта в детальное DTO с полотном. */
export function toReportDetail(rec: MockReportRecord): ReportDetail {
  return { ...toReportSummary(rec), revision: rec.revision, document: rec.document };
}

function toFolderDto(folder: MockFolderRecord): ReportFolder {
  const actor = currentReportActor();
  return {
    id: folder.id,
    section: folder.section,
    parentId: folder.parentId,
    name: folder.name,
    sortOrder: folder.sortOrder,
    canManage: folder.section === 'personal' ? folder.ownerId === actor.id : actor.canManageShared,
  };
}

/** MSW-хендлеры дерева, папок, шаринга и избранного раздела «Отчёты». */
export const reportsFolderShareHandlers = [
  http.get('/api/v1/reports/tree', ({ request }) => {
    const url = new URL(request.url);
    const section = (url.searchParams.get('section') ?? 'shared') as ReportFolderSection;
    const actor = currentReportActor();
    const allVisible = state.reports
      .filter((r) => computeReportAccess(r).canView)
      .map(toReportSummary);
    const sectionItems = allVisible.filter((r) => r.section === section);
    const visibleReports =
      section === 'personal' ? sectionItems.filter((r) => !r.sharedWithMe) : sectionItems;
    const sharedWithMe = section === 'personal' ? sectionItems.filter((r) => r.sharedWithMe) : [];
    const visibleFolders = state.folders
      .filter((f) => f.section === section && (section !== 'personal' || f.ownerId === actor.id))
      .map(toFolderDto);
    const canCreate = section === 'personal' ? true : actor.canManageShared;

    const body: ReportTreeResponse = {
      section,
      folders: visibleFolders,
      reports: visibleReports,
      favorites: allVisible.filter((r) => r.isFavorite && r.section !== 'project'),
      sharedWithMe,
      canCreateFolder: canCreate,
      canCreateReport: canCreate,
    };
    return HttpResponse.json(body);
  }),

  http.post('/api/v1/reports/folders', async ({ request }) => {
    const parsed = createReportFolderBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректные данные папки', 400);
    }
    const actor = currentReportActor();
    if (parsed.data.section !== 'personal' && !actor.canManageShared) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Нет права создавать папки', 403);
    }
    const duplicate = state.folders.some(
      (f) =>
        f.section === parsed.data.section &&
        (f.parentId ?? null) === (parsed.data.parentId ?? null) &&
        f.name.trim().toLowerCase() === parsed.data.name.trim().toLowerCase(),
    );
    if (duplicate) {
      return mockReportError(
        ErrorCode.REPORT_FOLDER_NAME_TAKEN,
        'Папка с таким названием уже существует',
        409,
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
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректные данные папки', 400);
    }
    const idx = state.folders.findIndex((f) => f.id === params.id);
    if (idx === -1) {
      return mockReportError(ErrorCode.REPORT_FOLDER_NOT_FOUND, 'Папка не найдена', 404);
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
      return mockReportError(ErrorCode.REPORT_FOLDER_NOT_FOUND, 'Папка не найдена', 404);
    }
    state.folders = state.folders
      .filter((f) => f.id !== target.id)
      .map((f) => (f.parentId === target.id ? { ...f, parentId: target.parentId } : f));
    state.reports = state.reports.map((r) =>
      r.base.folderId === target.id ? { ...r, base: { ...r.base, folderId: target.parentId } } : r,
    );
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/v1/reports/:id/shares', ({ params }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canShare) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Доступ запрещён', 403);
    }
    return HttpResponse.json({ reportId: rec.base.id, rules: rec.shares });
  }),

  http.put('/api/v1/reports/:id/shares', async ({ params, request }) => {
    const rec = state.reports.find((r) => r.base.id === params.id);
    if (!rec || !computeReportAccess(rec).canShare) {
      return mockReportError(ErrorCode.REPORT_FORBIDDEN, 'Доступ запрещён', 403);
    }
    const parsed = updateReportSharesBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return mockReportError(ErrorCode.VALIDATION_FAILED, 'Некорректные правила доступа', 400);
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
];
