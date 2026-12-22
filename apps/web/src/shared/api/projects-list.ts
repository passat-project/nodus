import { useQuery } from '@tanstack/react-query';
import type {
  FilterGroup,
  Paginated,
  ProjectGroup,
  ProjectListItem,
  ProjectStage,
  ProjectType,
} from '@nodus/contracts';
import { PAGINATION_MAX_LIMIT } from '@nodus/contracts';

import { api } from '../api-client.js';

/**
 * Справочники модуля проектов — shared (потребители: журнал, фильтры задач и
 * писем, палитра Ctrl+K, пикеры форм, атрибуты-проекты). Ключи под общим
 * префиксом `projects` — инвалидации модуля достают всё.
 */
export const projectsKeys = {
  all: ['projects'] as const,
  /** Счётчики раздела «Проекты» для левой рейки (#1416). */
  counters: () => [...projectsKeys.all, 'counters'] as const,
  /** Полный видимый справочник для пикеров/фильтров (с опциональным `filterTree`, #1749). */
  options: (filterTreeKey?: string) =>
    filterTreeKey
      ? ([...projectsKeys.all, 'options', filterTreeKey] as const)
      : ([...projectsKeys.all, 'options'] as const),
  types: (includeArchived = false) => [...projectsKeys.all, 'types', includeArchived] as const,
  groups: () => [...projectsKeys.all, 'groups'] as const,
  /** Счётчики папок-портфелей журнала (#559): видимый срез по статусам,
   *  `scope` — переключатель «Все / Мои» (цифры колонки = срез журнала). */
  groupCounts: (scope: 'all' | 'mine' = 'all') =>
    [...projectsKeys.all, 'groups', 'counts', scope] as const,
  /** Префикс портфелей: список папок и счётчики журнала. */
  groupsPrefix: () => [...projectsKeys.all, 'groups'] as const,
  journal: (params: Record<string, string | undefined>) =>
    [...projectsKeys.all, 'journal', params] as const,
  /** Префикс всех журналов: событие проекта перечитывает любой фильтр. */
  journals: () => [...projectsKeys.all, 'journal'] as const,
  detail: (id: string) => [...projectsKeys.all, 'detail', id] as const,
  members: (id: string) => [...projectsKeys.all, 'members', id] as const,
  history: (id: string) => [...projectsKeys.all, 'history', id] as const,
  /** Справочник статусов маршрутов проектов для фильтров списка (#856). */
  stages: () => [...projectsKeys.all, 'stages'] as const,
  /** Доступные кнопки-переходы конкретного проекта (#856). */
  transitions: (id: string) => [...projectsKeys.all, 'transitions', id] as const,
  /** Префикс всех кэшей переходов проектов (#856). */
  transitionsAll: () => [...projectsKeys.all, 'transitions'] as const,
  /** Доступные действия без смены статуса конкретного проекта (#856). */
  actions: (id: string) => [...projectsKeys.all, 'actions', id] as const,
  /** Префикс всех кэшей действий проектов (#856). */
  actionsAll: () => [...projectsKeys.all, 'actions'] as const,
  /** Префикс всех карточек проектов (инвалидация при правке маршрута). */
  detailsAll: () => [...projectsKeys.all, 'detail'] as const,
  /** Дерево структуры проекта (#467): узлы + виды узлов. */
  structure: (id: string) => [...projectsKeys.all, 'structure', id] as const,
  /** Префикс всех деревьев: агрегаты узлов зависят от задач проекта (#467). */
  structures: () => [...projectsKeys.all, 'structure'] as const,
  /** Префикс списка папок проекта (#435, #865). */
  folders: (id: string) => [...projectsKeys.all, id, 'folders'] as const,
  /** Доступные действия конкретной папки (#865). */
  nodeActions: (projectId: string, nodeId: string) =>
    [...projectsKeys.all, 'node-actions', projectId, nodeId] as const,
  /** Префикс всех кэшей действий папок проекта (#865). */
  nodeActionsAll: (projectId: string) => [...projectsKeys.all, 'node-actions', projectId] as const,
};

/** Предохранитель добора: 10 × 100 = 1000 проектов — выше штата портала. */
const PROJECTS_MAX_PAGES = 10;

/** Видимый справочник целиком (scope=all: открытые + секретные моего
 *  участия); опционально применяет серверный `filterTree` атрибута (#1749). */
export async function fetchAllProjects(
  filterTree?: FilterGroup | null,
  signal?: AbortSignal,
): Promise<Paginated<ProjectListItem>> {
  const items: ProjectListItem[] = [];
  let cursor: string | null = null;
  const serializedTree =
    filterTree && filterTree.items.length > 0 ? JSON.stringify(filterTree) : null;
  for (let page = 0; page < PROJECTS_MAX_PAGES; page += 1) {
    if (signal?.aborted) break;
    const params = new URLSearchParams({
      scope: 'all',
      limit: String(PAGINATION_MAX_LIMIT),
    });
    if (serializedTree) params.set('filterTree', serializedTree);
    if (cursor) params.set('cursor', cursor);
    const result = await api<Paginated<ProjectListItem>>(`/projects?${params}`, { signal });
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, nextCursor: null };
}

export function useProjectsList(
  options: { enabled?: boolean; filterTree?: FilterGroup | null } = {},
) {
  const key =
    options.filterTree && options.filterTree.items.length > 0
      ? JSON.stringify(options.filterTree)
      : undefined;
  return useQuery({
    queryKey: projectsKeys.options(key),
    queryFn: ({ signal }) => fetchAllProjects(options.filterTree, signal),
    enabled: options.enabled ?? true,
  });
}

/** Каталог типов проектов (создание проекта; архивные — по флагу). */
export function useProjectTypes(includeArchived = false, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: projectsKeys.types(includeArchived),
    queryFn: () =>
      api<ProjectType[]>(`/projects/types?includeArchived=${includeArchived ? 'true' : 'false'}`),
    enabled: options.enabled ?? true,
  });
}

/** Портфели — плоский список папок журнала (фильтр журнала, поле формы).
 *  Архива у папки нет (13.11.2026): список всегда полный. */
export function useProjectGroups(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: projectsKeys.groups(),
    queryFn: () => api<ProjectGroup[]>('/projects/groups'),
    enabled: options.enabled ?? true,
  });
}

/** Справочник всех статусов маршрутов активных типов проектов (#856):
 *  используется в серверном фильтре «Статус» журнала проектов. */
export function useProjectStages(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: projectsKeys.stages(),
    queryFn: () => api<ProjectStage[]>('/projects/stages'),
    staleTime: 60_000,
    enabled: options.enabled ?? true,
  });
}
