import { HttpResponse } from 'msw';
import type {
  CreateSavedViewBody,
  FilterWorkspaceResponse,
  FolderListItem,
  ListEntity,
  ListExportStatus,
  PinRef,
  SavedView,
} from '@nodus/contracts';
import { ErrorCode, systemBuiltinDefaultForViewKey } from '@nodus/contracts';

import { getMockActor } from '../../../mocks/mock-actor.js';

/** Запись сохранённого вида в моковом хранилище с владельцем и ключом представления. */
export interface StoredView extends SavedView {
  ownerId: string | null;
  viewKey: string | null;
}

/** Настройки фильтров и колонок компании по умолчанию для конкретного `viewKey`. */
export interface CompanyDefaultEntry {
  viewKey: string;
  defaultViewId: string | null;
  defaultBuiltinId: string | null;
  visibleFields: string[] | null;
  defaultsEpoch: number;
  fieldsEpoch: number;
  updatedAt: string;
}

/** Личные предпочтения пользователя по закреплённому фильтру и видимым полям. */
export interface UserPrefEntry {
  pinnedViewId: string | null;
  pinnedBuiltinId: string | null;
  visibleFields: string[] | null;
  pinnedEpoch: number;
  fieldsEpoch: number;
}

/** Реестр моковых сохранённых представлений. */
export const viewStore = new Map<string, StoredView>();
/** Реестр дефолтных настроек компании по ключу экрана. */
export const companyDefaults = new Map<string, CompanyDefaultEntry>();
/** Реестр пользовательских предпочтений по ключу `actorId:viewKey`. */
export const userPrefs = new Map<string, UserPrefEntry>();
/** Реестр статусов фоновых задач экспорта CSV. */
export const exportJobs = new Map<string, { status: ListExportStatus }>();
/** Реестр сгенерированных CSV-файлов по их идентификатору. */
export const exportedFiles = new Map<string, string>();

/** Флаг принудительной постановки экспорта в очередь (используется в тестах). */
let alwaysQueue = false;

/** Возвращает текущее значение флага принудительной очереди экспорта. */
export function isAlwaysQueueExport(): boolean {
  return alwaysQueue;
}

/** Включает или отключает принудительную постановку экспорта в асинхронную очередь. */
export function forceMockExportQueue(value: boolean): void {
  alwaysQueue = value;
}

/** Считается ли текущий мок-актор системным администратором (parity с `SystemRole.ADMIN`). */
export function isMockAdmin(): boolean {
  const actor = getMockActor() as {
    permissions?: readonly string[];
    role?: string;
    roles?: readonly string[];
  };
  if (actor.roles?.includes('admin') || actor.role === 'admin') return true;
  return Boolean(actor.permissions?.includes('directory.manage'));
}

/** Преобразует внутреннюю запись хранилища в публичный DTO `SavedView`. */
export function dto(view: StoredView): SavedView {
  return {
    id: view.id,
    name: view.name,
    entity: view.entity,
    scope: view.scope,
    level: view.level,
    filter: view.filter,
    ...(view.filterTree ? { filterTree: view.filterTree } : {}),
    includeColumns: view.includeColumns,
    ...(view.taskScope ? { taskScope: view.taskScope } : {}),
    sort: view.sort,
    group: view.group,
    totals: view.totals,
    columns: view.columns,
    createdAt: view.createdAt,
    createdBy: view.createdBy,
  };
}

/** Формирует стандартный JSON-ответ об ошибке для моковых обработчиков `/views`. */
export function badRequest(code: ErrorCode, status: number, details?: unknown) {
  return HttpResponse.json({ code, message: code, ...(details ? { details } : {}) }, { status });
}

/** Собирает ответ рабочего пространства фильтров для текущего актора и экрана. */
export function buildWorkspace(
  actorId: string,
  viewKey: string,
  entity: ListEntity,
  projectId?: string | null,
  registryId?: string | null,
): FilterWorkspaceResponse {
  const all = [...viewStore.values()].filter((v) => v.entity === entity);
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
  // Синхронно с FilterDefaultsService: после первого применения админом (defaultsEpoch > 1)
  // сброшенный дефолт (null) не откатывается к системному пресету.
  const fallbackPin: PinRef | null =
    cDefEpoch > 1
      ? companyPin
      : (companyPin ?? (sysBuiltin ? { kind: 'builtin', builtinId: sysBuiltin } : null));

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

/** Возвращает тестовые строки и экстрактор значений для мокового экспорта CSV. */
export async function rowsOfExport(entity: ListEntity): Promise<{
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

/** Извлекает отображаемое значение поля папки для экспорта CSV. */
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

/** Формирует содержимое CSV-файла с UTF-8 BOM и разделителем `;`. */
export function csvOf(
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
