import { NO_PORTFOLIO_FILTER, SYSTEM_FIELD_IDS } from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import { escapeLikePattern as escapeLike } from '../../core/database/like-pattern.js';
import type { ProjectListFilter } from './projects.repository.types.js';

/**
 * Сборка единого `WHERE` журнала проектов (#52, #856): видимость (открытые +
 * секретные моего участия или `project.view_secret`), фильтры роли, типа,
 * стадии маршрута, системного архива, портфеля, заказчика и поиска по шифру/имени.
 */
export function buildProjectVisibleWhere(filter: ProjectListFilter): Prisma.ProjectWhereInput {
  const and: Prisma.ProjectWhereInput[] = [];
  if (!filter.seeAll) {
    const openOrMine: Prisma.ProjectWhereInput[] = [{ visibility: 'open' }];
    if (filter.myProjectIds.length > 0) openOrMine.push({ id: { in: filter.myProjectIds } });
    and.push({ OR: openOrMine });
  }
  const mine = filter.participantOf;
  if (mine) and.push({ id: { in: filter.myProjectIds } });
  if (mine && filter.roleSource) {
    and.push({
      participants: { some: { userId: mine, source: { in: filter.roleSource } } },
    });
  }
  if (filter.memberId) and.push({ participants: { some: { userId: filter.memberId } } });
  if (filter.actionRequiredForUserId) {
    and.push({
      actionHolders: { some: { userId: filter.actionRequiredForUserId } },
    });
  }
  if (filter.visibility) and.push({ visibility: filter.visibility });
  if (filter.status) and.push({ status: filter.status });
  if (filter.typeId) and.push({ typeId: filter.typeId });
  if (filter.stageId) {
    and.push({ stageId: filter.stageId });
  } else if (filter.stageIds && filter.stageIds.length > 0) {
    and.push({ stageId: { in: filter.stageIds } });
  }
  // Системный архив ортогонален статусу маршрута (#856): при явном legacy-фильтре
  // `status=archived` не отсекаем архивную выборку фильтром `archived=exclude`.
  if (filter.archived === 'only') {
    and.push({ archivedAt: { not: null } });
  } else if (filter.archived === 'exclude' && filter.status !== 'archived') {
    and.push({ archivedAt: null });
  }
  if (filter.portfolioId) {
    and.push({
      portfolioId: filter.portfolioId === NO_PORTFOLIO_FILTER ? null : filter.portfolioId,
    });
  }
  if (filter.clientId) {
    and.push({
      customFields: { path: [SYSTEM_FIELD_IDS.projectClient], equals: filter.clientId },
    });
  }
  if (filter.search) {
    const needle = escapeLike(filter.search);
    and.push({
      OR: [
        { name: { contains: needle, mode: 'insensitive' } },
        {
          customFields: {
            path: [SYSTEM_FIELD_IDS.projectCode],
            string_contains: needle,
          },
        },
      ],
    });
  }
  return and.length > 0 ? { AND: and } : {};
}

/** Собирает `ProjectListFilter` из query-параметров списка проектов (#52, #856, #1416). */
export function buildProjectListFilter(params: {
  userId: string;
  seeAll: boolean;
  myProjectIds: string[];
  query: {
    scope: 'mine' | 'all';
    role?: string;
    search?: string;
    visibility?: 'open' | 'secret';
    status?: 'active' | 'completed' | 'archived';
    typeId?: string;
    stageId?: string;
    archived?: 'exclude' | 'only' | 'all';
    portfolioId?: string;
    clientId?: string;
    memberId?: string;
    actionRequired?: boolean;
  };
  sortBy: ProjectListFilter['sortBy'];
  sortDir: ProjectListFilter['sortDir'];
  orderedStageIds?: readonly string[];
  expandedStageIds?: string[];
}): ProjectListFilter {
  const {
    userId,
    seeAll,
    myProjectIds,
    query,
    sortBy,
    sortDir,
    orderedStageIds,
    expandedStageIds,
  } = params;
  const roleSource =
    query.role === undefined
      ? null
      : query.role === 'participant'
        ? ['task', 'member']
        : [query.role];
  return {
    participantOf: query.scope === 'mine' || query.role !== undefined ? userId : null,
    roleSource,
    myProjectIds,
    seeAll,
    search: query.search,
    visibility: query.visibility,
    status: query.status,
    typeId: query.typeId,
    stageId: expandedStageIds ? undefined : query.stageId,
    stageIds: expandedStageIds,
    archived: query.status === 'archived' ? 'all' : (query.archived ?? 'exclude'),
    sortBy,
    sortDir,
    orderedStageIds,
    portfolioId: query.portfolioId,
    clientId: query.clientId,
    memberId: query.memberId,
    actionRequiredForUserId: query.actionRequired ? userId : undefined,
  };
}
