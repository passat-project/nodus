import {
  matchesWithLayout,
  type FilterGroup,
  type ProjectArchivedFilter,
  type ProjectListItem,
  type ProjectSortDir,
  type ProjectSortField,
  type ProjectStatus,
  type ProjectVisibility,
} from '@nodus/contracts';

import { primaryProjectRole, type ProjectRole } from '../../../shared/lib/project-role.js';
import { inPortfolioFolder } from './portfolio-folders.js';

/** Роль в проекте для фильтра «Моя роль» (контракт query). */
export type ProjectRoleFilter = ProjectRole;

export { primaryProjectRole };

export interface ProjectJournalFilters {
  /** `all` — весь видимый срез (открытые + секретные моего участия). */
  scope: 'all' | 'mine';
  search?: string;
  role?: ProjectRoleFilter;
  visibility?: ProjectVisibility;
  /** Устаревший агрегатный статус — сохранён для обратной совместимости URL/пресетов. */
  status?: ProjectStatus;
  /** Тип проекта (UUID, #856). */
  typeId?: string;
  /** Конкретная стадия маршрута проекта (UUID, #856). */
  stageId?: string;
  /** Набор стадий маршрута (UUID[], #856). */
  stageIds?: string[];
  /** Фильтр системного архива (`exclude` по умолчанию, `only`, `all`, #856). */
  archived?: ProjectArchivedFilter;
  /** Поле серверной сортировки списка (#856). */
  sortBy?: ProjectSortField;
  /** Направление серверной сортировки списка (#856). */
  sortDir?: ProjectSortDir;
  /** Папка-портфель: uuid портфеля или `none` — без портфеля (#559). */
  portfolioId?: string;
  /** Проекты сотрудника (вкладка «Проекты» карточки сотрудника). */
  memberId?: string;
  /** Проекты заказчика (вкладка «Проекты» карточки контрагента). */
  clientId?: string;
  /** Только проекты, ожидающие ручной кнопки маршрута от текущего пользователя (#1416). */
  actionRequired?: boolean;
  /** Универсальное дерево условий фильтрации (#1319). */
  filterTree?: FilterGroup | null;
  /** Идентификатор сохранённого серверного фильтра (`viewId`, #1319). */
  viewId?: string;
}

/** Проверяет, содержит ли дерево условий фильтрации правило по заданному полю (#1319). */
export function hasFilterTreeField(tree: FilterGroup | null | undefined, field: string): boolean {
  if (!tree) return false;
  return tree.items.some((item) =>
    item.kind === 'rule' ? item.field === field : hasFilterTreeField(item, field),
  );
}

/** Соответствие id колонки таблицы `projects.list` полю серверной сортировки (#856). */
export const PROJECT_SERVER_SORT_FIELD: Readonly<Record<string, ProjectSortField>> = {
  code: 'code',
  name: 'name',
  status: 'stage',
  endDate: 'endDate',
  activityAt: 'activity',
};

/** Выбранная папка из фильтра журнала: `all` — «Все проекты» (#559). */
export function folderOfFilter(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : 'all';
}

/** Фильтр системного архива: по умолчанию архивные скрыты (`exclude`). */
export function archivedOfFilter(value: unknown): ProjectArchivedFilter | undefined {
  return value === 'exclude' || value === 'only' || value === 'all' ? value : undefined;
}

/** Собирает серверные фильтры журнала проектов из состояния тулбара и сортировки (#1431, #1319). */
export function buildProjectJournalFilters(args: {
  scope: 'all' | 'mine';
  search: string;
  state: Record<string, unknown>;
  archived: ProjectArchivedFilter | undefined;
  serverSort: { field: string; dir: 'asc' | 'desc' } | null;
  actionRequiredActive: boolean;
  filterTree?: FilterGroup | null;
  viewId?: string;
}): ProjectJournalFilters {
  const { scope, search, state, archived, serverSort, actionRequiredActive, filterTree, viewId } =
    args;
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  const sortBy = serverSort ? PROJECT_SERVER_SORT_FIELD[serverSort.field] : undefined;
  return {
    scope,
    search,
    role: typeof state.role === 'string' ? (state.role as ProjectRoleFilter) : undefined,
    visibility:
      state.visibility === 'open' || state.visibility === 'secret' ? state.visibility : undefined,
    typeId: str(state.typeId),
    stageId: str(state.stageId),
    archived,
    sortBy,
    sortDir: sortBy ? serverSort?.dir : undefined,
    portfolioId: str(state.portfolio),
    actionRequired: actionRequiredActive || undefined,
    ...(filterTree ? { filterTree } : {}),
    ...(viewId ? { viewId } : {}),
  };
}

/** Параметры запроса журнала (пустые значения не уходят в URL). */
export function projectJournalParams(
  filters: ProjectJournalFilters,
): Record<string, string | undefined> {
  return {
    scope: filters.scope,
    search: filters.search?.trim() || undefined,
    role: filters.role,
    visibility: filters.visibility,
    status: filters.status,
    typeId: filters.typeId,
    stageId: filters.stageId,
    stageIds: filters.stageIds?.length ? filters.stageIds.join(',') : undefined,
    archived: filters.archived,
    sortBy: filters.sortBy,
    sortDir: filters.sortDir,
    portfolioId: filters.portfolioId,
    memberId: filters.memberId,
    clientId: filters.clientId,
    actionRequired: filters.actionRequired ? 'true' : undefined,
    filterTree: filters.filterTree ? JSON.stringify(filters.filterTree) : undefined,
    viewId: filters.viewId,
  };
}

/** URL страницы журнала (курсор — opaque-токен сервера). */
export function projectJournalUrl(
  params: Record<string, string | undefined>,
  cursor: string | null,
  limit = 50,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  query.set('limit', String(limit));
  if (cursor) query.set('cursor', cursor);
  return `/projects?${query}`;
}

/** Удовлетворяет ли строка фильтрам журнала (оптимистичная вставка новой
 *  записи только в подходящие кэши — канон patterns.md, I4; поиск учитывает
 *  раскладку клавиатуры). */
export function matchesProjectFilters(
  project: ProjectListItem,
  filters: ProjectJournalFilters,
): boolean {
  const search = filters.search?.trim();
  if (search) {
    const haystack = `${project.code ?? ''} ${project.name}`;
    if (!matchesWithLayout(haystack, search)) return false;
  }
  if (filters.visibility && project.visibility !== filters.visibility) return false;
  if (filters.status && project.status !== filters.status) return false;
  if (filters.typeId && project.type?.id !== filters.typeId) return false;
  if (filters.stageId && project.stage.id !== filters.stageId) return false;
  if (filters.stageIds?.length && !filters.stageIds.includes(project.stage.id)) return false;
  const archived = filters.archived ?? 'exclude';
  if (archived === 'exclude' && project.archivedAt !== null) return false;
  if (archived === 'only' && project.archivedAt === null) return false;
  if (filters.portfolioId && !inPortfolioFolder(project, filters.portfolioId)) return false;
  if (filters.clientId && project.client?.id !== filters.clientId) return false;
  // Превью обрезано (≤5): для оптимистичной вставки этого достаточно —
  // создатель/руководитель/помощники в него попадают всегда.
  if (filters.memberId && !project.membersPreview.some((m) => m.id === filters.memberId)) {
    return false;
  }
  const role = primaryProjectRole(project.myMembership);
  if (filters.role && role !== filters.role) return false;
  if (filters.scope === 'mine' && role === null) return false;
  if (filters.actionRequired && !project.requiresMyAction) return false;
  return true;
}
