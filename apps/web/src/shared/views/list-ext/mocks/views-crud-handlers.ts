import { http, HttpResponse } from 'msw';
import type {
  CreateSavedViewBody,
  FolderListItem,
  ListEntity,
  UpdateSavedViewBody,
} from '@nodus/contracts';
import { createSavedViewBodySchema, ErrorCode, updateSavedViewBodySchema } from '@nodus/contracts';

import { getMockActor } from '../../../mocks/mock-actor.js';
import { applyMockExt } from './mock-list-ext.js';
import {
  badRequest,
  companyDefaults,
  csvOf,
  dto,
  exportedFiles,
  exportJobs,
  isAlwaysQueueExport,
  isMockAdmin,
  rowsOfExport,
  userPrefs,
  viewStore,
  type StoredView,
} from './views-mock-state.js';

/** Моковые обработчики CRUD сохранённых видов (`/views`) и экспорта CSV. */
export const viewsCrudHandlers = [
  http.get('/api/v1/views', ({ request }) => {
    const url = new URL(request.url);
    const actor = getMockActor();
    const journal = url.searchParams.get('journal');
    const projectId = url.searchParams.get('projectId');
    const typeId = url.searchParams.get('typeId');
    const entity = url.searchParams.get('entity') as ListEntity | null;
    const all = [...viewStore.values()];
    let views: StoredView[];
    if (projectId) {
      views = all.filter(
        (view) =>
          view.scope.kind === 'project' &&
          view.scope.projectId === projectId &&
          (view.level !== 'personal' || view.ownerId === actor.id),
      );
    } else if (typeId) {
      views = all.filter(
        (view) => view.scope.kind === 'type_default' && view.scope.typeId === typeId,
      );
    } else if (journal === 'true') {
      views = all.filter(
        (view) =>
          view.scope.kind === 'journal' &&
          (view.level === 'company' || (view.level === 'personal' && view.ownerId === actor.id)),
      );
    } else {
      return badRequest(ErrorCode.VALIDATION_FAILED, 400);
    }
    const filtered = entity ? views.filter((view) => view.entity === entity) : views;
    const rank = (view: StoredView) =>
      view.level === 'company'
        ? 0
        : view.level === 'project'
          ? 1
          : view.level === 'type_default'
            ? 2
            : 3;
    return HttpResponse.json(
      filtered.sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt)).map(dto),
    );
  }),

  http.post('/api/v1/views', async ({ request }) => {
    const parsed = createSavedViewBodySchema.safeParse(await request.json());
    if (!parsed.success) return badRequest(ErrorCode.VALIDATION_FAILED, 422);
    const body = parsed.data as CreateSavedViewBody;
    const level =
      body.scope.kind === 'journal'
        ? body.level === 'company'
          ? 'company'
          : 'personal'
        : body.scope.kind === 'type_default'
          ? 'type_default'
          : (body.level ?? 'personal');
    if (body.level !== undefined && body.level !== level) {
      return badRequest(ErrorCode.VALIDATION_FAILED, 422, { scope: body.scope.kind, level });
    }
    if (level === 'company' && !isMockAdmin()) {
      return badRequest(ErrorCode.FORBIDDEN, 403);
    }
    const actor = getMockActor();
    const now = new Date().toISOString();
    const view: StoredView = {
      id: crypto.randomUUID(),
      name: body.name,
      entity: body.entity,
      scope: body.scope,
      level,
      filter: body.filter,
      ...(body.filterTree ? { filterTree: body.filterTree } : {}),
      includeColumns: body.includeColumns ?? false,
      ...(body.taskScope ? { taskScope: body.taskScope } : {}),
      sort: body.sort,
      group: body.group,
      totals: body.totals,
      columns: body.columns,
      createdAt: now,
      createdBy: actor.id,
      ownerId: level === 'personal' ? actor.id : null,
      viewKey: body.scope.kind === 'journal' ? (body.scope.viewKey ?? null) : null,
    };
    viewStore.set(view.id, view);
    return HttpResponse.json(dto(view), { status: 201 });
  }),

  http.patch('/api/v1/views/:id', async ({ params, request }) => {
    const view = viewStore.get(String(params.id));
    if (!view) return badRequest(ErrorCode.NOT_FOUND, 404);
    const parsed = updateSavedViewBodySchema.safeParse(await request.json());
    if (!parsed.success) return badRequest(ErrorCode.VALIDATION_FAILED, 422);
    const patch = parsed.data as UpdateSavedViewBody;
    const actor = getMockActor();
    if (view.level === 'company' && !isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
    if (view.level === 'personal' && view.ownerId !== actor.id) {
      return badRequest(ErrorCode.NOT_FOUND, 404);
    }
    if (patch.level !== undefined && patch.level !== view.level) {
      if (
        view.scope.kind !== 'journal' ||
        (patch.level !== 'personal' && patch.level !== 'company')
      ) {
        return badRequest(ErrorCode.VALIDATION_FAILED, 422);
      }
      if (!isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
      if (view.level === 'company' && patch.level === 'personal') {
        for (const c of companyDefaults.values()) {
          if (c.defaultViewId === view.id) c.defaultViewId = null;
        }
        for (const [prefKey, p] of userPrefs.entries()) {
          if (!prefKey.startsWith(`${actor.id}:`) && p.pinnedViewId === view.id) {
            p.pinnedViewId = null;
          }
        }
        view.ownerId = actor.id;
      } else {
        view.ownerId = null;
      }
      view.level = patch.level;
    }
    Object.assign(view, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
      ...(patch.filterTree !== undefined ? { filterTree: patch.filterTree ?? undefined } : {}),
      ...(patch.includeColumns !== undefined ? { includeColumns: patch.includeColumns } : {}),
      ...(patch.taskScope !== undefined ? { taskScope: patch.taskScope ?? undefined } : {}),
      ...(patch.sort !== undefined ? { sort: patch.sort } : {}),
      ...(patch.group !== undefined ? { group: patch.group ?? undefined } : {}),
      ...(patch.totals !== undefined ? { totals: patch.totals } : {}),
      ...(patch.columns !== undefined ? { columns: patch.columns } : {}),
    });
    return HttpResponse.json(dto(view));
  }),

  http.delete('/api/v1/views/:id', ({ params }) => {
    const view = viewStore.get(String(params.id));
    if (!view) return badRequest(ErrorCode.NOT_FOUND, 404);
    const actor = getMockActor();
    if (view.level === 'company' && !isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
    if (view.level === 'personal' && view.ownerId !== actor.id) {
      return badRequest(ErrorCode.NOT_FOUND, 404);
    }
    viewStore.delete(view.id);
    for (const c of companyDefaults.values()) {
      if (c.defaultViewId === view.id) c.defaultViewId = null;
    }
    for (const p of userPrefs.values()) {
      if (p.pinnedViewId === view.id) p.pinnedViewId = null;
    }
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/views/export', async ({ request }) => {
    const body = (await request.json()) as CreateSavedViewBody;
    const source = await rowsOfExport(body.entity);
    const ext = applyMockExt<FolderListItem>({
      rows: source.items,
      filter: body.filter,
      sort: body.sort,
      group: undefined,
      totals: [],
      entity: body.entity,
      valueOf: source.valueOf,
      definitions: [],
    });
    const rows = ext.items;
    const fileId = crypto.randomUUID();
    exportedFiles.set(fileId, csvOf(body, rows, source.valueOf));
    if (!isAlwaysQueueExport() && rows.length <= 1000) {
      return HttpResponse.json({
        status: 'done',
        fileId,
        url: `/api/v1/files/${fileId}/content?exp=${Math.floor(Date.now() / 1000) + 600}&sig=${'0'.repeat(64)}`,
      });
    }
    const exportId = crypto.randomUUID();
    exportJobs.set(exportId, { status: { status: 'running' } });
    setTimeout(() => {
      exportJobs.set(exportId, {
        status: {
          status: 'done',
          fileId,
          url: `/api/v1/files/${fileId}/content?exp=${Math.floor(Date.now() / 1000) + 600}&sig=${'0'.repeat(64)}`,
        },
      });
    }, 50);
    return HttpResponse.json({ status: 'queued', exportId });
  }),

  http.get('/api/v1/views/export/:id', ({ params }) => {
    const entry = exportJobs.get(String(params.id));
    if (!entry) return badRequest(ErrorCode.NOT_FOUND, 404);
    return HttpResponse.json(entry.status);
  }),

  http.get('/api/v1/files/:id/content', ({ params }) => {
    const content = exportedFiles.get(String(params.id));
    if (content === undefined) return badRequest(ErrorCode.NOT_FOUND, 404);
    return new HttpResponse(content, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="export.csv"',
      },
    });
  }),
];
