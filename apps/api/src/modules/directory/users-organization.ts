import {
  extractActorTokens,
  type AuthUser,
  type FilterGroup,
  type ListUsersQuery,
  type MyOrganization,
  type Paginated,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import {
  filterTreeHasCustomField,
  filterTreeHasField,
} from '../../core/ports/filter-tree-eval.port.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import { runPaginatedWithLayoutFallback } from '../../core/search/layout-fallback.helper.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor, ProjectReader } from '../projects/ports/project-reader.port.js';
import type { SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import type { DepartmentsRepository } from './departments.repository.js';
import { toListItem, toUserCard } from './user-dto.js';
import { userFilterSqlSpec } from './user-filter-sql.js';
import { cardWithRefs } from './users-custom-fields.js';
import type { UsersRepository } from './users.repository.js';

/**
 * Чтение справочника и оргструктуры сотрудника (#919): список, «Кто я» и
 * карточка профиля. Вынесено из `users.service.ts` (I5): сценарии не меняют
 * данные и не участвуют в транзакциях — им нужны только репозитории и
 * подпись аватара.
 */

export interface OrganizationDeps {
  users: UsersRepository;
  org: OrgStructureReader;
  departments: DepartmentsRepository;
  avatarUrlOf: (fileId: string | null) => string | null;
  /** Реестр атрибутов (#814): имена ссылок значений карточки (I3 — порт). */
  registry: CustomFieldRegistry;
  /** Порт сохранённых фильтров и резолвер субъектов (#1319). */
  savedViews?: SavedViewReader;
  actorResolver?: FilterActorResolver;
  /** Порт видимости проектов для маскирования `cf.*` типа `project` в `filterTree` (#1749). */
  projects?: ProjectReader;
}

/** Сборка зависимостей read-сценариев (users.service → users-organization, I5). */
export function organizationDepsOf(
  users: UsersRepository,
  org: OrgStructureReader,
  departments: DepartmentsRepository,
  avatarUrlOf: (fileId: string | null) => string | null,
  registry: CustomFieldRegistry,
  savedViews?: SavedViewReader,
  actorResolver?: FilterActorResolver,
  projects?: ProjectReader,
): OrganizationDeps {
  return { users, org, departments, avatarUrlOf, registry, savedViews, actorResolver, projects };
}

/** Страница сотрудников с фильтрами: поиск (с автосменой раскладки), подразделение, статус, filterTree/viewId.
 *  По умолчанию возвращает только действующих (`status = 'active'`), если клиент явно не указал
 *  `status`, `includeInactive=true` или правило по полю `status` в `filterTree`/`viewId` (#1873). */
export async function listUsersOf(
  query: ListUsersQuery,
  deps: OrganizationDeps,
  actor?: AuthUser,
): Promise<Paginated<UserListItem>> {
  let extraFilter: Prisma.Sql | undefined;
  let viewTree: FilterGroup | null = null;
  if (query.viewId || query.filterTree) {
    const now = new Date();
    viewTree =
      query.viewId && deps.savedViews && actor
        ? await deps.savedViews.resolveFilterTree(query.viewId, 'employee', actor)
        : null;
    const tokens = extractActorTokens([viewTree, query.filterTree]);
    const resolvedActors =
      tokens.length > 0 && deps.actorResolver && actor
        ? await deps.actorResolver.resolveTokens(actor, tokens)
        : EMPTY_RESOLVED_ACTORS;
    const defs = await deps.registry.definitions({ target: { kind: 'employee' } });
    const needsHidden =
      Boolean(deps.projects && actor) &&
      (filterTreeHasCustomField(viewTree) || filterTreeHasCustomField(query.filterTree));
    const hiddenProjectIds = needsHidden
      ? (await deps.projects!.viewScopeFor(actor!)).hiddenProjectIds
      : [];
    const spec = userFilterSqlSpec(new Map(defs.map((d) => [d.id, d])), hiddenProjectIds);
    const parts: Prisma.Sql[] = [];
    if (viewTree) {
      parts.push(
        filterTreeSql(viewTree, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: true,
        }),
      );
    }
    if (query.filterTree) {
      parts.push(
        filterTreeSql(query.filterTree, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: false,
        }),
      );
    }
    if (parts.length > 0) {
      extraFilter = parts.length === 1 ? parts[0] : Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
    }
  }
  const hasExplicitStatus =
    Boolean(query.status) ||
    query.includeInactive === true ||
    filterTreeHasField(viewTree, 'status') ||
    filterTreeHasField(query.filterTree, 'status');
  const effectiveStatus = query.status ?? (hasExplicitStatus ? undefined : 'active');
  /** Загружает и маппит одну страницу сотрудников по переданной строке поиска. */
  const runPage = async (effectiveSearch: string): Promise<Paginated<UserListItem>> => {
    const page = await deps.users.findPage(
      {
        search: effectiveSearch || undefined,
        departmentId: query.departmentId,
        status: effectiveStatus,
        ...(extraFilter ? { extraFilter } : {}),
      },
      query.cursor,
      query.limit,
    );
    return {
      items: page.items.map((row) => toListItem(row, deps.avatarUrlOf)),
      nextCursor: page.nextCursor,
    };
  };
  /** Проверяет наличие хотя бы одного сотрудника по исходному запросу (защита конца пагинации). */
  const probeOriginal = async (originalQuery: string): Promise<boolean> => {
    const probe = await deps.users.findPage(
      {
        search: originalQuery,
        departmentId: query.departmentId,
        status: effectiveStatus,
        ...(extraFilter ? { extraFilter } : {}),
      },
      undefined,
      1,
    );
    return probe.items.length > 0;
  };
  const { result } = await runPaginatedWithLayoutFallback(
    query.search,
    Boolean(query.cursor),
    runPage,
    (res) => res.items.length === 0,
    probeOriginal,
  );
  return result;
}

/**
 * «Кто я»: профиль, руководитель, подразделение с путём от корня и
 * подчинённые по оргструктуре. Руководитель берётся из прямой связи или
 * главы подразделения (порт), подчинённые — из того же порта, что у
 * видимости задач.
 */
export async function myOrganizationOf(
  userId: string,
  deps: OrganizationDeps,
): Promise<MyOrganization> {
  const user = await deps.users.findListById(userId);
  if (!user) throw DomainException.notFound('User not found');
  const managerId = user.managerId ?? (await deps.org.managerChainOf(userId))[0] ?? null;
  const [manager, subordinateIds] = await Promise.all([
    managerId ? deps.users.findListById(managerId) : Promise.resolve(null),
    deps.org.subordinateIds(userId),
  ]);
  const subordinateRows = await deps.users.findListByIds(subordinateIds);
  const departmentIds = user.departmentId
    ? await deps.departments.findParentChain(user.departmentId)
    : [];
  const nameById = new Map(
    (await deps.departments.findNamesByIds(departmentIds)).map((row) => [row.id, row.name]),
  );
  // Цепочка идёт от самого подразделения вверх — путь показываем от корня.
  const path = [...departmentIds].reverse().flatMap((id) => {
    const name = nameById.get(id);
    return name ? [{ id, name }] : [];
  });
  return {
    user: toListItem(user, deps.avatarUrlOf),
    manager: manager ? toListItem(manager, deps.avatarUrlOf) : null,
    department: path.length > 0 ? { id: path.at(-1)!.id, name: path.at(-1)!.name, path } : null,
    subordinates: subordinateRows.map((row) => toListItem(row, deps.avatarUrlOf)),
    subordinatesTotal: subordinateIds.length,
  };
}

/** Карточка сотрудника; отсутствующий — 404 (как и остальные маршруты).
 *  Ссылки кастомных атрибутов гидрируются глазами зрителя (#814). */
export async function userCardOf(
  id: string,
  deps: OrganizationDeps,
  actor: ProjectActor,
): Promise<UserCard> {
  const row = await deps.users.findCardById(id);
  if (!row) throw DomainException.notFound('User not found');
  return cardWithRefs(toUserCard(row, deps.avatarUrlOf), deps.registry, actor);
}
