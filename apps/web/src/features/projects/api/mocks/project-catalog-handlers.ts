import { http, HttpResponse } from 'msw';
import {
  DEFAULT_PROJECT_TYPE_FORM,
  ErrorCode,
  isEmployeeOnlyCard,
  mergeProjectSchemeLayout,
  Permission,
  projectSchemeLayoutPatchSchema,
  projectSchemeOf,
  projectGroupCreateBodySchema,
  projectGroupUpdateBodySchema,
  projectTypeCreateBodySchema,
  projectTypeUpdateBodySchema,
  type ProjectGroup,
  type ProjectType,
  formSlots,
} from '@nodus/contracts';

import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import { demoNodeKinds } from '../../../../shared/mocks/data/project-nodes.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import {
  demoParticipantRowsOf,
  demoProjectGroups,
  demoProjectTypes,
} from '../../../../shared/mocks/data/projects.js';
import { visibleProjectRows } from '../../../../shared/mocks/data/project-views.js';

const invalid = () =>
  HttpResponse.json(
    { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
    { status: 400 },
  );

/** Слоты формы типа — существующие определения, не глобальные переменные
 *  (зеркало `assertProjectTypeForm`). */
export function projectTypeFormIssues(form: {
  fields: readonly unknown[];
}): { fieldId: string; reason: 'unknown_field' | 'not_bindable' }[] {
  const byId = new Map(demoCustomFieldDefinitions.map((definition) => [definition.id, definition]));
  const issues: { fieldId: string; reason: 'unknown_field' | 'not_bindable' }[] = [];
  for (const slot of formSlots(form)) {
    const definition = byId.get(slot.fieldId);
    // Публичный реестр сервера employee-only не отдаёт — в форме это
    // unknown_field (#814, C26), как и несуществующий атрибут.
    if (!definition || isEmployeeOnlyCard(definition)) {
      issues.push({ fieldId: slot.fieldId, reason: 'unknown_field' });
    } else if (definition.isCompany) {
      issues.push({ fieldId: slot.fieldId, reason: 'not_bindable' });
    }
  }
  return issues;
}

const formInvalid = (fieldIds: { fieldId: string; reason: string }[]) =>
  HttpResponse.json(
    {
      code: ErrorCode.PROJECT_TYPE_FORM_INVALID,
      message: 'Project type form is invalid',
      details: { fieldIds, reason: fieldIds[0]?.reason ?? 'unknown_field' },
    },
    { status: 422 },
  );
const forbidden = () =>
  HttpResponse.json({ code: ErrorCode.FORBIDDEN, message: 'Forbidden' }, { status: 403 });
const notFound = () =>
  HttpResponse.json(
    { code: ErrorCode.NOT_FOUND, message: 'Catalog entry not found' },
    { status: 404 },
  );
const conflict = () =>
  HttpResponse.json(
    { code: ErrorCode.CONFLICT, message: 'Name is already taken' },
    { status: 409 },
  );

function includeArchivedOf(request: Request): boolean {
  return new URL(request.url).searchParams.get('includeArchived') === 'true';
}

/** Слот формы типа ↔ привязка атрибута к типу (сервер держит их вместе,
 *  Р10 #631): добавленный слот привязывает атрибут к типу, убранный —
 *  снимает привязку (значения живых проектов не трогаются). */
function syncFieldBindings(
  typeId: string,
  before: readonly string[],
  after: readonly string[],
): void {
  for (const fieldId of after) {
    if (before.includes(fieldId)) continue;
    const definition = demoCustomFieldDefinitions.find((entry) => entry.id === fieldId);
    if (definition && !definition.bindings.projectTypeIds.includes(typeId)) {
      definition.bindings.projectTypeIds.push(typeId);
    }
  }
  for (const fieldId of before) {
    if (after.includes(fieldId)) continue;
    const definition = demoCustomFieldDefinitions.find((entry) => entry.id === fieldId);
    if (definition) {
      definition.bindings.projectTypeIds = definition.bindings.projectTypeIds.filter(
        (id) => id !== typeId,
      );
    }
  }
}

/**
 * Справочники модуля в моках (#52): типы проектов, портфели, настройки
 * портала. Регистрируются ДО параметрического `/projects/:id` (gotcha
 * msw-query: MSW матчит по порядку массива, `/projects/types` иначе уйдёт
 * в карточку проекта).
 */
export const projectCatalogHandlers = [
  http.get('/api/v1/projects/types', ({ request }) => {
    const includeArchived = includeArchivedOf(request);
    return HttpResponse.json(
      demoProjectTypes.filter((entry) => includeArchived || entry.archivedAt === null),
    );
  }),

  http.post('/api/v1/projects/types', async ({ request }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return forbidden();
    const parsed = projectTypeCreateBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    if (demoProjectTypes.some((entry) => entry.name === parsed.data.name)) return conflict();
    // Основа-копия (#857): форма и допустимые типы папок — с живой основы
    // (архивной/чужой — 404, зеркало сервера).
    const baseTypeId = parsed.data.base?.kind === 'copy' ? parsed.data.base.typeId : null;
    const source = baseTypeId
      ? demoProjectTypes.find((entry) => entry.id === baseTypeId && entry.archivedAt === null)
      : undefined;
    if (baseTypeId && !source) return notFound();
    const form = parsed.data.form ?? (source ? structuredClone(source.form) : null);
    if (form) {
      const issues = projectTypeFormIssues(form);
      if (issues.length > 0) return formInvalid(issues);
    }
    const type: ProjectType = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      workflowId: source?.workflowId ?? crypto.randomUUID(),
      icon: parsed.data.icon ?? 'file-text',
      color: parsed.data.color ?? 'blue',
      form: form ?? DEFAULT_PROJECT_TYPE_FORM,
      kindIds: source ? (source.kindIds === null ? null : [...source.kindIds]) : null,
      archivedAt: null,
    };
    syncFieldBindings(
      type.id,
      [],
      formSlots(type.form).map((slot) => slot.fieldId),
    );
    demoProjectTypes.push(type);
    return HttpResponse.json(type, { status: 201 });
  }),

  http.patch('/api/v1/projects/types/:id', async ({ params, request }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return forbidden();
    const parsed = projectTypeUpdateBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    const type = demoProjectTypes.find((entry) => entry.id === String(params.id));
    if (!type) return notFound();
    if (
      parsed.data.name &&
      demoProjectTypes.some((entry) => entry.id !== type.id && entry.name === parsed.data.name)
    ) {
      return conflict();
    }
    if (parsed.data.form) {
      const issues = projectTypeFormIssues(parsed.data.form);
      if (issues.length > 0) return formInvalid(issues);
    }
    if (parsed.data.kindIds !== undefined && parsed.data.kindIds !== null) {
      const alive = new Set(
        demoNodeKinds.filter((kind) => kind.archivedAt === null).map((kind) => kind.id),
      );
      if (parsed.data.kindIds.some((id) => !alive.has(id))) {
        return HttpResponse.json(
          { code: ErrorCode.PROJECT_NODE_INVALID, message: 'Node kind is not available' },
          { status: 422 },
        );
      }
    }
    if (parsed.data.name) type.name = parsed.data.name;
    if (parsed.data.icon) type.icon = parsed.data.icon;
    if (parsed.data.color) type.color = parsed.data.color;
    // Форма — замена целиком; дубль fieldId режет схема (422), привязки
    // атрибутов типа синхронизируются со слотами.
    if (parsed.data.form) {
      syncFieldBindings(
        type.id,
        formSlots(type.form).map((slot) => slot.fieldId),
        formSlots(parsed.data.form).map((slot) => slot.fieldId),
      );
      type.form = parsed.data.form;
    }
    if (parsed.data.kindIds !== undefined) type.kindIds = parsed.data.kindIds;
    if (parsed.data.scheme !== undefined) type.scheme = parsed.data.scheme;
    return HttpResponse.json(type);
  }),

  http.put('/api/v1/projects/types/:id/scheme/layout', async ({ params, request }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return forbidden();
    const parsed = projectSchemeLayoutPatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    const type = demoProjectTypes.find((entry) => entry.id === String(params.id));
    if (!type) return notFound();
    const next = mergeProjectSchemeLayout(projectSchemeOf(type.scheme), parsed.data);
    type.scheme = next;
    return HttpResponse.json({ scheme: next });
  }),

  http.delete('/api/v1/projects/types/:id', ({ params }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return forbidden();
    const type = demoProjectTypes.find((entry) => entry.id === String(params.id));
    if (!type) return notFound();
    type.archivedAt = new Date().toISOString();
    return HttpResponse.json(type);
  }),

  http.post('/api/v1/projects/types/:id/restore', ({ params }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return forbidden();
    const type = demoProjectTypes.find((entry) => entry.id === String(params.id));
    if (!type) return notFound();
    type.archivedAt = null;
    return HttpResponse.json(type);
  }),

  http.get('/api/v1/projects/groups', () => HttpResponse.json(demoProjectGroups)),

  // Счётчики папок журнала (#559): видимый срез по статусам — зеркало API.
  // `scope=mine` сужает до моего участия тем же правилом, что журнал.
  http.get('/api/v1/projects/groups/counts', ({ request }) => {
    const actor = getMockActor();
    const scope = new URL(request.url).searchParams.get('scope');
    let rows = visibleProjectRows(actor);
    if (scope === 'mine') {
      rows = rows.filter((row) =>
        demoParticipantRowsOf(row.id).some((entry) => entry.userId === actor.id),
      );
    }
    const byPortfolio = new Map<
      string | null,
      { portfolioId: string | null; active: number; completed: number; archived: number }
    >();
    const entryOf = (portfolioId: string | null) => {
      const key = portfolioId;
      const current = byPortfolio.get(key);
      if (current) return current;
      const created = { portfolioId, active: 0, completed: 0, archived: 0 };
      byPortfolio.set(key, created);
      return created;
    };
    for (const row of rows) {
      const entry = entryOf(row.portfolioId);
      if (row.status === 'active' || row.status === 'completed' || row.status === 'archived') {
        entry[row.status] += 1;
      }
    }
    entryOf(null);
    return HttpResponse.json([...byPortfolio.values()]);
  }),

  http.post('/api/v1/projects/groups', async ({ request }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_CREATE)) return forbidden();
    const parsed = projectGroupCreateBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    const group: ProjectGroup = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
    };
    demoProjectGroups.push(group);
    return HttpResponse.json(group, { status: 201 });
  }),

  http.patch('/api/v1/projects/groups/:id', async ({ params, request }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_MANAGE)) return forbidden();
    const parsed = projectGroupUpdateBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    const group = demoProjectGroups.find((entry) => entry.id === String(params.id));
    if (!group) return notFound();
    if (parsed.data.name) group.name = parsed.data.name;
    return HttpResponse.json(group);
  }),

  http.delete('/api/v1/projects/groups/:id/permanent', ({ params }) => {
    if (!getMockActor().permissions.includes(Permission.PROJECT_MANAGE)) return forbidden();
    const index = demoProjectGroups.findIndex((entry) => entry.id === String(params.id));
    if (index < 0) return notFound();
    demoProjectGroups.splice(index, 1);
    return new HttpResponse(null, { status: 204 });
  }),

  // Настройки портала (#738): маршруты удалены вместе с настройкой видимости
  // новых проектов — моков GET/PUT /settings/portal больше нет.
];
