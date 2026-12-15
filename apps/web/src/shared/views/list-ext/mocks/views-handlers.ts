import { http, HttpResponse } from 'msw';
import type {
  CreateSavedViewBody,
  FilterWorkspaceResponse,
  FolderListItem,
  ListEntity,
  ListExportStatus,
  PinRef,
  SavedView,
  UpdateSavedViewBody,
} from '@nodus/contracts';
import {
  applyCompanyFilterDefaultsBodySchema,
  createSavedViewBodySchema,
  ErrorCode,
  isValidBuiltinFilterId,
  systemBuiltinDefaultForViewKey,
  updateSavedViewBodySchema,
  updateUserFilterPrefsBodySchema,
} from '@nodus/contracts';

import { getMockActor } from '../../../mocks/mock-actor.js';
import { applyMockExt } from './mock-list-ext.js';

/**
 * Мок-сервер `/views` (#435, #1319): сохранённые фильтры, рабочее пространство
 * `workspace`, личные предпочтения `prefs`, админская команда «Применить для всех»
 * с честной логикой эпох (начальная эпоха `2`, 403 не-админу, 422 на `personal`)
 * и выгрузка CSV.
 */

interface StoredView extends SavedView {
  ownerId: string | null;
  viewKey: string | null;
}

interface CompanyDefaultEntry {
  viewKey: string;
  defaultViewId: string | null;
  defaultBuiltinId: string | null;
  visibleFields: string[] | null;
  defaultsEpoch: number;
  fieldsEpoch: number;
  updatedAt: string;
}

interface UserPrefEntry {
  pinnedViewId: string | null;
  pinnedBuiltinId: string | null;
  visibleFields: string[] | null;
  pinnedEpoch: number;
  fieldsEpoch: number;
}

const store = new Map<string, StoredView>();
const companyDefaults = new Map<string, CompanyDefaultEntry>();
const userPrefs = new Map<string, UserPrefEntry>();
const exports = new Map<string, { status: ListExportStatus }>();
const files = new Map<string, string>();

let alwaysQueue = false;
export function forceMockExportQueue(value: boolean): void {
  alwaysQueue = value;
}

/** Считается ли текущий мок-актор системным администратором (parity с `SystemRole.ADMIN`). */
function isMockAdmin(): boolean {
  const actor = getMockActor() as {
    permissions?: readonly string[];
    role?: string;
    roles?: readonly string[];
  };
  if (actor.roles?.includes('admin') || actor.role === 'admin') return true;
  return Boolean(actor.permissions?.includes('directory.manage'));
}

function dto(view: StoredView): SavedView {
  return {
    id: view.id,
    name: view.name,
    entity: view.entity,
    scope: view.scope,
    level: view.level,
    filter: view.filter,
    ...(view.filterTree ? { filterTree: view.filterTree } : {}),
    includeColumns: view.includeColumns,
    sort: view.sort,
    group: view.group,
    totals: view.totals,
    columns: view.columns,
    createdAt: view.createdAt,
    createdBy: view.createdBy,
  };
}

function badRequest(code: ErrorCode, status: number, details?: unknown) {
  return HttpResponse.json({ code, message: code, ...(details ? { details } : {}) }, { status });
}

function buildWorkspace(
  actorId: string,
  viewKey: string,
  entity: ListEntity,
  projectId?: string | null,
  registryId?: string | null,
): FilterWorkspaceResponse {
  const all = [...store.values()].filter((v) => v.entity === entity);
  const views = all
    .filter((v) => {
      if (v.scope.kind === 'journal') {
        const keyOk =
          entity === 'task'
            ? v.viewKey === null || v.viewKey === 'tasks' || v.viewKey === viewKey
            : v.viewKey === null || v.viewKey === viewKey;
        return (
          keyOk && (v.level === 'company' || (v.level === 'personal' && v.ownerId === actorId))
        );
      }
      if (projectId && v.scope.kind === 'project' && v.scope.projectId === projectId) {
        return v.level === 'project' || v.ownerId === actorId;
      }
      if (registryId && v.scope.kind === 'registry' && v.scope.registryId === registryId) {
        return v.ownerId === actorId;
      }
      return false;
    })
    .sort((a, b) => {
      const rank = (x: StoredView) => (x.level === 'company' ? 0 : x.level === 'project' ? 1 : 2);
      return rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt);
    })
    .map(dto);

  const comp = companyDefaults.get(viewKey);
  const pref = userPrefs.get(`${actorId}:${viewKey}`);
  const cDefEpoch = comp?.defaultsEpoch ?? 1;
  const cFldEpoch = comp?.fieldsEpoch ?? 1;

  const companyPin: PinRef | null = comp?.defaultViewId
    ? { kind: 'view', viewId: comp.defaultViewId }
    : comp?.defaultBuiltinId
      ? { kind: 'builtin', builtinId: comp.defaultBuiltinId }
      : null;
  const sysBuiltin = systemBuiltinDefaultForViewKey(viewKey);
  const fallbackPin: PinRef | null =
    companyPin ?? (sysBuiltin ? { kind: 'builtin', builtinId: sysBuiltin } : null);

  let effectivePin: PinRef | null;
  if (!pref || pref.pinnedEpoch < cDefEpoch) {
    effectivePin = fallbackPin;
  } else if (pref.pinnedViewId) {
    effectivePin = { kind: 'view', viewId: pref.pinnedViewId };
  } else if (pref.pinnedBuiltinId) {
    effectivePin = { kind: 'builtin', builtinId: pref.pinnedBuiltinId };
  } else {
    effectivePin = null;
  }
  if (effectivePin?.kind === 'view') {
    const id = effectivePin.viewId;
    if (!views.some((v) => v.id === id)) effectivePin = null;
  }

  const effectiveVisibleFields =
    !pref || pref.fieldsEpoch < cFldEpoch ? (comp?.visibleFields ?? null) : pref.visibleFields;

  return {
    viewKey,
    entity,
    views,
    effectivePin,
    effectiveVisibleFields,
    companyDefaultsMeta: {
      defaultsEpoch: cDefEpoch,
      fieldsEpoch: cFldEpoch,
      defaultPin: companyPin,
      visibleFields: comp?.visibleFields ?? null,
      updatedAt: comp?.updatedAt ?? null,
    },
    canManageCompanyDefaults: isMockAdmin(),
  };
}

async function rowsOfExport(entity: ListEntity): Promise<{
  items: FolderListItem[];
  valueOf: (row: FolderListItem, field: string) => string | number | null;
}> {
  if (entity === 'folder') {
    const folders: FolderListItem[] = (
      [
        ['1', 'Стадия П'],
        ['2', 'Комплект КЖ-01'],
        ['3', 'Раздел АР'],
      ] as [string, string][]
    ).map(([n, name]) => ({
      id: `f0000000-0000-4000-8000-00000000000${n}`,
      projectId: 'p0000000-0000-4000-8000-000000000001',
      parentId: null,
      kindId: `k0000000-0000-4000-8000-00000000000${n}`,
      name,
      code: null,
      customFields: {},
      createdAt: '2026-11-01T00:00:00.000Z',
    }));
    return { items: folders, valueOf: folderListValue };
  }
  return { items: [], valueOf: () => null };
}

function folderListValue(row: FolderListItem, field: string): string | number | null {
  switch (field) {
    case 'name':
      return row.name;
    case 'kind':
      return row.kindId;
    case 'createdAt':
      return row.createdAt;
    default:
      return (row.customFields as Record<string, unknown> | undefined)?.[field] != null
        ? String((row.customFields as Record<string, unknown>)[field])
        : null;
  }
}

export const viewsHandlers = [
  http.get('/api/v1/views/workspace', ({ request }) => {
    const url = new URL(request.url);
    const viewKey = url.searchParams.get('viewKey');
    const entity = url.searchParams.get('entity') as ListEntity | null;
    if (!viewKey || !entity) return badRequest(ErrorCode.VALIDATION_FAILED, 400);
    const actor = getMockActor();
    return HttpResponse.json(
      buildWorkspace(
        actor.id,
        viewKey,
        entity,
        url.searchParams.get('projectId'),
        url.searchParams.get('registryId'),
      ),
    );
  }),

  http.put('/api/v1/views/prefs/:viewKey', async ({ params, request }) => {
    const viewKey = String(params.viewKey);
    const parsed = updateUserFilterPrefsBodySchema.safeParse(await request.json());
    if (!parsed.success) return badRequest(ErrorCode.VALIDATION_FAILED, 400);
    const body = parsed.data;
    const actor = getMockActor();
    const comp = companyDefaults.get(viewKey);
    if (body.pinned !== undefined && body.pinned !== null) {
      if (body.pinned.kind === 'view') {
        const v = store.get(body.pinned.viewId);
        if (!v || (v.level === 'personal' && v.ownerId !== actor.id)) {
          return badRequest(ErrorCode.NOT_FOUND, 404);
        }
      } else if (!isValidBuiltinFilterId(body.entity, body.pinned.builtinId)) {
        return badRequest(ErrorCode.LIST_FIELD_INVALID, 422);
      }
    }
    const key = `${actor.id}:${viewKey}`;
    const cur: UserPrefEntry = userPrefs.get(key) ?? {
      pinnedViewId: null,
      pinnedBuiltinId: null,
      visibleFields: null,
      pinnedEpoch: 0,
      fieldsEpoch: 0,
    };
    if (body.pinned !== undefined) {
      cur.pinnedViewId = body.pinned?.kind === 'view' ? body.pinned.viewId : null;
      cur.pinnedBuiltinId = body.pinned?.kind === 'builtin' ? body.pinned.builtinId : null;
      cur.pinnedEpoch = comp?.defaultsEpoch ?? 1;
    }
    if (body.visibleFields !== undefined) {
      cur.visibleFields = body.visibleFields ? [...body.visibleFields] : null;
      cur.fieldsEpoch = comp?.fieldsEpoch ?? 1;
    }
    userPrefs.set(key, cur);
    return HttpResponse.json(
      buildWorkspace(actor.id, viewKey, body.entity, body.projectId, body.registryId),
    );
  }),

  http.post('/api/v1/views/company-defaults/apply', async ({ request }) => {
    if (!isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
    const parsed = applyCompanyFilterDefaultsBodySchema.safeParse(await request.json());
    if (!parsed.success) return badRequest(ErrorCode.VALIDATION_FAILED, 400);
    const body = parsed.data;
    if (body.applyDefaultFilter && body.defaultViewId) {
      const v = store.get(body.defaultViewId);
      if (!v || v.level !== 'company' || v.entity !== body.entity) {
        return badRequest(ErrorCode.LIST_FIELD_INVALID, 422);
      }
    }
    const existing = companyDefaults.get(body.viewKey);
    const next: CompanyDefaultEntry = existing
      ? {
          ...existing,
          defaultViewId: body.applyDefaultFilter
            ? (body.defaultViewId ?? null)
            : existing.defaultViewId,
          defaultBuiltinId: body.applyDefaultFilter
            ? (body.defaultBuiltinId ?? null)
            : existing.defaultBuiltinId,
          defaultsEpoch: body.applyDefaultFilter
            ? existing.defaultsEpoch + 1
            : existing.defaultsEpoch,
          visibleFields: body.applyVisibleFields
            ? body.visibleFields
              ? [...body.visibleFields]
              : null
            : existing.visibleFields,
          fieldsEpoch: body.applyVisibleFields ? existing.fieldsEpoch + 1 : existing.fieldsEpoch,
          updatedAt: new Date().toISOString(),
        }
      : {
          viewKey: body.viewKey,
          defaultViewId: body.applyDefaultFilter ? (body.defaultViewId ?? null) : null,
          defaultBuiltinId: body.applyDefaultFilter ? (body.defaultBuiltinId ?? null) : null,
          visibleFields: body.applyVisibleFields
            ? body.visibleFields
              ? [...body.visibleFields]
              : null
            : null,
          defaultsEpoch: body.applyDefaultFilter ? 2 : 1,
          fieldsEpoch: body.applyVisibleFields ? 2 : 1,
          updatedAt: new Date().toISOString(),
        };
    companyDefaults.set(body.viewKey, next);
    const actor = getMockActor();
    return HttpResponse.json(
      buildWorkspace(actor.id, body.viewKey, body.entity, body.projectId, body.registryId),
    );
  }),

  http.get('/api/v1/views', ({ request }) => {
    const url = new URL(request.url);
    const actor = getMockActor();
    const journal = url.searchParams.get('journal');
    const projectId = url.searchParams.get('projectId');
    const typeId = url.searchParams.get('typeId');
    const entity = url.searchParams.get('entity') as ListEntity | null;
    const all = [...store.values()];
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
      sort: body.sort,
      group: body.group,
      totals: body.totals,
      columns: body.columns,
      createdAt: now,
      createdBy: actor.id,
      ownerId: level === 'personal' ? actor.id : null,
      viewKey: body.scope.kind === 'journal' ? (body.scope.viewKey ?? null) : null,
    };
    store.set(view.id, view);
    return HttpResponse.json(dto(view), { status: 201 });
  }),

  http.patch('/api/v1/views/:id', async ({ params, request }) => {
    const view = store.get(String(params.id));
    if (!view) return badRequest(ErrorCode.NOT_FOUND, 404);
    const parsed = updateSavedViewBodySchema.safeParse(await request.json());
    if (!parsed.success) return badRequest(ErrorCode.VALIDATION_FAILED, 422);
    const patch = parsed.data as UpdateSavedViewBody;
    const actor = getMockActor();
    if (view.level === 'company' && !isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
    if (view.level === 'personal' && view.ownerId !== actor.id) {
      return badRequest(ErrorCode.NOT_FOUND, 404);
    }
    Object.assign(view, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
      ...(patch.filterTree !== undefined ? { filterTree: patch.filterTree ?? undefined } : {}),
      ...(patch.includeColumns !== undefined ? { includeColumns: patch.includeColumns } : {}),
      ...(patch.sort !== undefined ? { sort: patch.sort } : {}),
      ...(patch.group !== undefined ? { group: patch.group ?? undefined } : {}),
      ...(patch.totals !== undefined ? { totals: patch.totals } : {}),
      ...(patch.columns !== undefined ? { columns: patch.columns } : {}),
    });
    return HttpResponse.json(dto(view));
  }),

  http.delete('/api/v1/views/:id', ({ params }) => {
    const view = store.get(String(params.id));
    if (!view) return badRequest(ErrorCode.NOT_FOUND, 404);
    const actor = getMockActor();
    if (view.level === 'company' && !isMockAdmin()) return badRequest(ErrorCode.FORBIDDEN, 403);
    if (view.level === 'personal' && view.ownerId !== actor.id) {
      return badRequest(ErrorCode.NOT_FOUND, 404);
    }
    store.delete(view.id);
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
    files.set(fileId, csvOf(body, rows, source.valueOf));
    if (!alwaysQueue && rows.length <= 1000) {
      return HttpResponse.json({
        status: 'done',
        fileId,
        url: `/api/v1/files/${fileId}/content?exp=${Math.floor(Date.now() / 1000) + 600}&sig=${'0'.repeat(64)}`,
      });
    }
    const exportId = crypto.randomUUID();
    exports.set(exportId, { status: { status: 'running' } });
    setTimeout(() => {
      exports.set(exportId, {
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
    const entry = exports.get(String(params.id));
    if (!entry) return badRequest(ErrorCode.NOT_FOUND, 404);
    return HttpResponse.json(entry.status);
  }),

  http.get('/api/v1/files/:id/content', ({ params }) => {
    const content = files.get(String(params.id));
    if (content === undefined) return badRequest(ErrorCode.NOT_FOUND, 404);
    return new HttpResponse(content, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="export.csv"',
      },
    });
  }),
];

function csvOf(
  body: CreateSavedViewBody,
  rows: readonly FolderListItem[],
  valueOf: (row: FolderListItem, field: string) => string | number | null,
): string {
  const header = body.columns.map((column) => column.field).join(';');
  const lines = rows.map((row) =>
    body.columns.map((column) => String(valueOf(row, column.field) ?? '')).join(';'),
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}
