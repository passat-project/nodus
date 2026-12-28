import { NO_PORTFOLIO_FILTER, SYSTEM_FIELD_IDS } from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import { escapeLikePattern as escapeLike } from '../../core/database/like-pattern.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import {
  buildSmartSearchPrismaAnd,
  buildSmartSearchSql,
} from '../../core/search/smart-search-sql.js';
import type { ProjectListFilter } from './projects.repository.types.js';

/**
 * Сборка единого `WHERE` журнала проектов (#52, #856): видимость (открытые +
 * секретные моего участия или `project.view_secret`), фильтры роли, типа,
 * стадии маршрута, системного архива, портфеля, заказчика и поиска по шифру/имени.
 */
export function buildProjectVisibleWhere(filter: ProjectListFilter): Prisma.ProjectWhereInput {
  const and: Prisma.ProjectWhereInput[] = [];
  if (AiPrivacyContext.shouldExcludeConfidential()) {
    and.push({ visibility: 'open' });
  } else if (!filter.seeAll) {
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
    // Многословный поиск в любом порядке по названию/шифру (основная выдача при search
    // идёт через SQL `buildProjectVisibleSql` с ё↔е и игнором дефисов/регистра шифра, #1964).
    const tokenConds = buildSmartSearchPrismaAnd<Prisma.ProjectWhereInput>(
      filter.search,
      (escaped) => ({
        OR: [
          { name: { contains: escaped, mode: 'insensitive' } },
          {
            customFields: {
              path: [SYSTEM_FIELD_IDS.projectCode],
              string_contains: escaped,
            },
          },
        ],
      }),
    );
    if (tokenConds.length > 0) {
      and.push(...tokenConds);
    } else {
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
  }
  return and.length > 0 ? { AND: and } : {};
}

/**
 * Сырой SQL-эквивалент `buildProjectVisibleWhere` поверх `projects p` (#1319):
 * обязательная рамка видимости (открытые + секретные участия или `project.view_secret`)
 * и базовые фильтры журнала для стыковки с `filterTreeSql`.
 */
export function buildProjectVisibleSql(filter: ProjectListFilter): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (AiPrivacyContext.shouldExcludeConfidential()) {
    parts.push(Prisma.sql`p.visibility = 'open'`);
  } else if (!filter.seeAll) {
    parts.push(
      filter.myProjectIds.length > 0
        ? Prisma.sql`(p.visibility = 'open' OR p.id = ANY(${filter.myProjectIds}::uuid[]))`
        : Prisma.sql`p.visibility = 'open'`,
    );
  }
  const mine = filter.participantOf;
  if (mine) {
    parts.push(
      filter.myProjectIds.length > 0
        ? Prisma.sql`p.id = ANY(${filter.myProjectIds}::uuid[])`
        : Prisma.sql`false`,
    );
  }
  if (mine && filter.roleSource) {
    parts.push(Prisma.sql`EXISTS (
      SELECT 1 FROM project_participants pp
      WHERE pp.project_id = p.id AND pp.user_id = ${mine}::uuid AND pp.source = ANY(${filter.roleSource}::text[])
    )`);
  }
  if (filter.memberId) {
    parts.push(Prisma.sql`EXISTS (
      SELECT 1 FROM project_participants pp
      WHERE pp.project_id = p.id AND pp.user_id = ${filter.memberId}::uuid
    )`);
  }
  if (filter.actionRequiredForUserId) {
    parts.push(Prisma.sql`EXISTS (
      SELECT 1 FROM project_action_holders pah
      WHERE pah.project_id = p.id AND pah.user_id = ${filter.actionRequiredForUserId}::uuid
    )`);
  }
  if (filter.visibility) parts.push(Prisma.sql`p.visibility = ${filter.visibility}`);
  if (filter.status) parts.push(Prisma.sql`p.status = ${filter.status}`);
  if (filter.typeId) parts.push(Prisma.sql`p.type_id = ${filter.typeId}::uuid`);
  if (filter.stageId) {
    parts.push(Prisma.sql`p.stage_id = ${filter.stageId}::uuid`);
  } else if (filter.stageIds && filter.stageIds.length > 0) {
    parts.push(Prisma.sql`p.stage_id = ANY(${filter.stageIds}::uuid[])`);
  }
  if (filter.archived === 'only') {
    parts.push(Prisma.sql`p.archived_at IS NOT NULL`);
  } else if (filter.archived === 'exclude' && filter.status !== 'archived') {
    parts.push(Prisma.sql`p.archived_at IS NULL`);
  }
  if (filter.portfolioId) {
    parts.push(
      filter.portfolioId === NO_PORTFOLIO_FILTER
        ? Prisma.sql`p.portfolio_id IS NULL`
        : Prisma.sql`p.portfolio_id = ${filter.portfolioId}::uuid`,
    );
  }
  if (filter.clientId) {
    const clientMatch = JSON.stringify({ [SYSTEM_FIELD_IDS.projectClient]: filter.clientId });
    parts.push(Prisma.sql`p.custom_fields @> ${clientMatch}::jsonb`);
  }
  if (filter.search) {
    // Единый умный поиск: многословность, ё↔е, регистронезависимый шифр и снятие дефисов (`5023` → `50-23`, #1964).
    parts.push(
      buildSmartSearchSql(filter.search, [
        { expr: Prisma.sql`p.name` },
        { expr: Prisma.sql`(p.custom_fields ->> ${SYSTEM_FIELD_IDS.projectCode})`, compact: true },
      ]),
    );
  }
  return parts.length > 0 ? Prisma.join(parts, ' AND ') : Prisma.sql`true`;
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
