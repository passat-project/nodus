import { http, HttpResponse } from 'msw';
import type { ListEntity } from '@nodus/contracts';
import {
  applyCompanyFilterDefaultsBodySchema,
  ErrorCode,
  isValidBuiltinFilterId,
  updateUserFilterPrefsBodySchema,
} from '@nodus/contracts';

import { getMockActor } from '../../../mocks/mock-actor.js';
import { viewsCrudHandlers } from './views-crud-handlers.js';
import {
  badRequest,
  buildWorkspace,
  companyDefaults,
  forceMockExportQueue,
  isMockAdmin,
  userPrefs,
  viewStore,
  type CompanyDefaultEntry,
  type UserPrefEntry,
} from './views-mock-state.js';

export { forceMockExportQueue };

/**
 * Мок-сервер `/views` (#435, #1319): сохранённые фильтры, рабочее пространство
 * `workspace`, личные предпочтения `prefs`, админская команда «Применить для всех»
 * с честной логикой эпох (начальная эпоха `2`, 403 не-админу, 422 на `personal`)
 * и выгрузка CSV.
 */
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
        const v = viewStore.get(body.pinned.viewId);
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
    if (body.applyDefaultFilter && !body.defaultViewId && body.defaultBuiltinId) {
      if (!isValidBuiltinFilterId(body.entity, body.defaultBuiltinId)) {
        return badRequest(ErrorCode.LIST_FIELD_INVALID, 422);
      }
    }
    if (body.applyDefaultFilter && body.defaultViewId) {
      const v = viewStore.get(body.defaultViewId);
      const compatibleViewKey =
        v &&
        v.scope.kind === 'journal' &&
        (v.scope.viewKey === undefined ||
          v.scope.viewKey === body.viewKey ||
          (body.entity === 'task' && v.scope.viewKey === 'tasks'));
      if (!v || v.level !== 'company' || v.entity !== body.entity || !compatibleViewKey) {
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

  ...viewsCrudHandlers,
];
