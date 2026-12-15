import {
  ErrorCode,
  normalizeTypeConfig,
  Permission,
  VIEWS_EVENTS,
  type AuthUser,
  type ListEntity,
  type SavedView,
  type ViewsWorkspaceQuery,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../workflows/ports/process-catalog-reader.port.js';
import type { SavedViewScopeContext } from './ports/saved-view-reader.port.js';
import { savedViewFrameRole, type SavedViewAccessDeps } from './saved-views-access.helper.js';
import {
  savedViewDto,
  type SavedViewRow,
  type SavedViewsRepository,
} from './saved-views.repository.js';

/** Белый список сущностей для каталога вкладок карточек (#637). */
const CARD_TAB_ENTITIES: ReadonlySet<ListEntity> = new Set(['task', 'letter', 'folder']);

/** Каталог доступных списков для вкладок карточек (#637): белый список `task|letter|folder`, включая `company`. */
export async function listSavedViewCatalog(
  repo: SavedViewsRepository,
  catalog: ProcessCatalogReader,
  projects: ProjectReader,
  user: AuthUser,
  entity?: ListEntity,
): Promise<SavedView[]> {
  const [company, personal, candidates] = await Promise.all([
    typeof repo.companyOf === 'function' ? repo.companyOf(entity) : Promise.resolve([]),
    repo.personalOf(user.id, entity),
    repo.allTypeDefaults(),
  ]);
  const isAdmin = user.permissions.includes(Permission.WORKFLOW_MANAGE);
  const visibleTypeDefaults: typeof candidates = [];
  for (const row of candidates) {
    if (entity && row.entity !== entity) continue;
    if (!CARD_TAB_ENTITIES.has(row.entity as ListEntity) || row.typeId === null) continue;
    const type = await catalog.typeById(row.typeId);
    if (type) {
      if (type.archivedAt) continue;
      if (
        !isAdmin &&
        (!catalog.isTypeVisibleFor || !(await catalog.isTypeVisibleFor(type.id, user.id)))
      ) {
        continue;
      }
    } else if (
      !projects?.isProjectTypeActive ||
      !(await projects.isProjectTypeActive(row.typeId))
    ) {
      continue;
    }
    visibleTypeDefaults.push(row);
  }
  const companyFiltered = company.filter((row) => CARD_TAB_ENTITIES.has(row.entity as ListEntity));
  const personalFiltered = personal.filter((row) =>
    CARD_TAB_ENTITIES.has(row.entity as ListEntity),
  );
  return [...visibleTypeDefaults, ...companyFiltered, ...personalFiltered].map(savedViewDto);
}

/** Собирает дефолтные фильтры типов, допустимых к созданию в указанном проекте. */
export async function creatableSavedViewTypeDefaults(
  repo: SavedViewsRepository,
  catalog: ProcessCatalogReader,
  projects: ProjectReader,
  projectId: string,
  userId: string,
) {
  const candidates = await repo.allTypeDefaults();
  const projectType = await projects.projectTypeOf(projectId);
  const allowed: typeof candidates = [];
  for (const row of candidates) {
    if (row.typeId === null) continue;
    const type = await catalog.typeById(row.typeId);
    if (!type || type.archivedAt) continue;
    if (catalog.isTypeVisibleFor && !(await catalog.isTypeVisibleFor(type.id, userId))) {
      continue;
    }
    const creation = normalizeTypeConfig(type.config).creation;
    if (creation.withoutProject) continue;
    if (projectType && creation.excludedProjectTypeIds.includes(projectType.id)) continue;
    allowed.push(row);
  }
  return allowed;
}

/** Сборка видимых фильтров для `GET /views/workspace` (общие + личные + проектные/реестровые). */
export async function listSavedViewsForWorkspace(
  deps: SavedViewAccessDeps,
  user: AuthUser,
  query: ViewsWorkspaceQuery,
): Promise<SavedView[]> {
  const journalRows = await deps.repo.journalForWorkspace(user.id, query.entity, query.viewKey);
  const extra: SavedViewRow[] = [];

  if (query.projectId) {
    const role = await savedViewFrameRole(deps, user, query.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    const [projShared, projPersonal] = await Promise.all([
      deps.repo.projectOf(query.projectId),
      deps.repo.personalInProject(user.id, query.projectId),
    ]);
    for (const r of [...projShared, ...projPersonal]) {
      if (r.entity === query.entity) extra.push(r);
    }
  }

  if (query.registryId) {
    if (!deps.registries || !(await deps.registries.canViewRegistry(query.registryId, user))) {
      throw DomainException.notFound('Registry not found');
    }
    const regPersonal = await deps.repo.personalInRegistry(user.id, query.registryId);
    for (const r of regPersonal) {
      if (r.entity === query.entity) extra.push(r);
    }
  }

  const dedup = new Map<string, SavedViewRow>();
  for (const r of [...journalRows, ...extra]) dedup.set(r.id, r);
  const rank = (r: SavedViewRow) => (r.level === 'company' ? 0 : r.level === 'project' ? 1 : 2);
  return [...dedup.values()]
    .sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime())
    .map(savedViewDto);
}

/** Проверяет соответствие сохранённого фильтра запрашиваемым сущности и рамке scope. */
export function validateSavedViewScope(
  row: SavedViewRow,
  viewId: string,
  entity: ListEntity,
  scopeCtx?: SavedViewScopeContext,
): void {
  if (row.entity !== entity) {
    throw new DomainException(
      ErrorCode.LIST_FIELD_INVALID,
      'Saved view entity mismatch',
      { viewId, expected: entity, actual: row.entity },
      422,
    );
  }
  if (row.scopeKind === 'project' && scopeCtx?.projectId && row.projectId !== scopeCtx.projectId) {
    throw new DomainException(
      ErrorCode.LIST_FIELD_INVALID,
      'Project view cannot be applied outside its project scope',
      { viewId, projectId: scopeCtx.projectId },
      422,
    );
  }
  if (
    row.scopeKind === 'registry' &&
    scopeCtx?.registryId &&
    row.registryId !== scopeCtx.registryId
  ) {
    throw new DomainException(
      ErrorCode.LIST_FIELD_INVALID,
      'Registry view cannot be applied outside its registry scope',
      { viewId, registryId: scopeCtx.registryId },
      422,
    );
  }
}

/** Публикует outbox-событие изменения общекорпоративных фильтров. */
export async function emitCompanyFiltersChanged(
  events: EventBus | undefined,
  tx: TransactionClient | undefined,
  viewKey: string,
  entity: ListEntity,
  actorId: string,
): Promise<void> {
  if (!events || !tx) return;
  await events.emit(
    tx,
    VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
    { viewKey, entity, kind: 'filter' },
    { actorId },
  );
}
