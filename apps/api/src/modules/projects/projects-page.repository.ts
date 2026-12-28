import { SYSTEM_FIELD_IDS } from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../../core/database/prisma.service.js';
import {
  findActivityPageWithPins,
  hydrateProjectRows,
  PINNED_AT_ISO_SQL,
  UPDATED_AT_ISO_SQL,
  type ProjectPageIdRow,
} from './projects-page-pins.repository.js';
import { findProjectsByRawSort } from './projects-sort.repository.js';
import { buildProjectVisibleSql } from './projects-where.helper.js';
import {
  projectListSelect,
  type ProjectListCursor,
  type ProjectListFilter,
  type ProjectListRow,
} from './projects.repository.types.js';

/** Строит SQL-выражение `ORDER BY` для страницы проектов при наличии `treeWhereSql`. */
function buildProjectSqlOrderBy(
  sortBy: NonNullable<ProjectListFilter['sortBy']>,
  sortDir: NonNullable<ProjectListFilter['sortDir']>,
  orderedStageIds: readonly string[] | undefined,
): Prisma.Sql {
  if (sortBy === 'stage') {
    const stages = [...(orderedStageIds ?? [])];
    return sortDir === 'asc'
      ? Prisma.sql`COALESCE(array_position(${stages}::uuid[], p.stage_id), 2147483647) ASC, p.updated_at DESC, p.id DESC`
      : Prisma.sql`COALESCE(array_position(${stages}::uuid[], p.stage_id), -1) DESC, p.updated_at DESC, p.id DESC`;
  }
  if (sortBy === 'code') {
    const codeKey = SYSTEM_FIELD_IDS.projectCode;
    return sortDir === 'asc'
      ? Prisma.sql`CASE WHEN NULLIF(BTRIM(p.custom_fields->>${codeKey}), '') IS NULL THEN 1 ELSE 0 END ASC,
          LOWER(COALESCE(NULLIF(BTRIM(p.custom_fields->>${codeKey}), ''), '')) ASC, p.name ASC, p.id ASC`
      : Prisma.sql`CASE WHEN NULLIF(BTRIM(p.custom_fields->>${codeKey}), '') IS NULL THEN 1 ELSE 0 END ASC,
          LOWER(COALESCE(NULLIF(BTRIM(p.custom_fields->>${codeKey}), ''), '')) DESC, p.name ASC, p.id ASC`;
  }
  if (sortBy === 'name') {
    return sortDir === 'asc'
      ? Prisma.sql`p.name ASC, p.id ASC`
      : Prisma.sql`p.name DESC, p.id DESC`;
  }
  if (sortBy === 'createdAt') {
    return sortDir === 'asc'
      ? Prisma.sql`p.created_at ASC, p.id ASC`
      : Prisma.sql`p.created_at DESC, p.id DESC`;
  }
  if (sortBy === 'endDate') {
    return sortDir === 'asc'
      ? Prisma.sql`p.ends_at ASC NULLS LAST, p.updated_at DESC, p.id DESC`
      : Prisma.sql`p.ends_at DESC NULLS LAST, p.updated_at DESC, p.id DESC`;
  }
  return sortDir === 'asc'
    ? Prisma.sql`p.updated_at ASC, p.id ASC`
    : Prisma.sql`p.updated_at DESC, p.id DESC`;
}

/** Выполняет фильтрацию, сортировку, курсор и LIMIT в SQL с возвратом карт `pinned_at` и `updated_at_iso`. */
async function findProjectsPageBySql(
  prisma: PrismaService,
  filter: ProjectListFilter,
  treeWhereSql: Prisma.Sql | undefined,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<{
  rows: ProjectListRow[];
  pinnedAtMap: Map<string, string>;
  updatedAtIsoMap: Map<string, string>;
}> {
  const visibleSql = buildProjectVisibleSql(filter);
  const whereSql = treeWhereSql ? Prisma.sql`${visibleSql} AND (${treeWhereSql})` : visibleSql;
  const sortBy = filter.sortBy ?? 'activity';
  const sortDir =
    filter.sortDir ?? (sortBy === 'activity' || sortBy === 'createdAt' ? 'desc' : 'asc');
  const take = limit + 1;

  if (sortBy === 'activity' && sortDir === 'desc' && filter.pinUserId) {
    const idRows = await findActivityPageWithPins(prisma, whereSql, filter.pinUserId, cursor, take);
    return hydrateProjectRows(prisma, idRows);
  }

  const withPins = Boolean(filter.pinUserId);
  const pinSelectSql = withPins
    ? Prisma.sql`, ${PINNED_AT_ISO_SQL} AS pinned_at`
    : Prisma.sql`, NULL::text AS pinned_at`;
  const pinJoinSql = filter.pinUserId
    ? Prisma.sql`LEFT JOIN project_pins pin ON pin.project_id = p.id AND pin.user_id = ${filter.pinUserId}::uuid`
    : Prisma.empty;
  const pinOrderSql = withPins
    ? Prisma.sql`(pin.pinned_at IS NOT NULL) DESC, pin.pinned_at DESC NULLS LAST, `
    : Prisma.empty;

  let idRows: ProjectPageIdRow[];
  if (sortBy === 'activity' && sortDir === 'desc') {
    const keysetSql =
      cursor?.kind === 'activity'
        ? Prisma.sql` AND ((p.updated_at < ${cursor.at}::timestamptz) OR (p.updated_at = ${cursor.at}::timestamptz AND p.id < ${cursor.id}::uuid))`
        : Prisma.empty;
    idRows = await prisma.$queryRaw<ProjectPageIdRow[]>(Prisma.sql`
      SELECT p.id${pinSelectSql}, ${UPDATED_AT_ISO_SQL} AS updated_at_iso
      FROM projects p
      ${pinJoinSql}
      WHERE ${whereSql}${keysetSql}
      ORDER BY ${pinOrderSql}p.updated_at DESC, p.id DESC
      LIMIT ${take}::int
    `);
  } else {
    const offset = cursor?.kind === 'offset' ? cursor.offset : 0;
    const orderBySql = buildProjectSqlOrderBy(sortBy, sortDir, filter.orderedStageIds);
    idRows = await prisma.$queryRaw<ProjectPageIdRow[]>(Prisma.sql`
      SELECT p.id${pinSelectSql}, ${UPDATED_AT_ISO_SQL} AS updated_at_iso
      FROM projects p
      ${pinJoinSql}
      WHERE ${whereSql}
      ORDER BY ${pinOrderSql}${orderBySql}
      OFFSET ${offset}::int
      LIMIT ${take}::int
    `);
  }

  return hydrateProjectRows(prisma, idRows);
}

/**
 * Запрашивает страницу журнала проектов вместе с картами точных микросекундных
 * меток `pinned_at` и `updated_at`, полученных из того же SQL-снимка без повторного запроса.
 */
export async function findProjectsPageWithPins(
  prisma: PrismaService,
  visibleWhere: Prisma.ProjectWhereInput,
  filter: ProjectListFilter,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<{
  rows: ProjectListRow[];
  pinnedAtMap: Map<string, string>;
  updatedAtIsoMap: Map<string, string>;
}> {
  if (filter.treeWhereSql || filter.pinUserId || filter.search) {
    return findProjectsPageBySql(prisma, filter, filter.treeWhereSql, cursor, limit);
  }
  const rows = await findProjectsPage(prisma, visibleWhere, filter, cursor, limit);
  return { rows, pinnedAtMap: new Map(), updatedAtIsoMap: new Map() };
}

/**
 * Запрашивает страницу журнала проектов с поддержкой личных закреплений (`project_pins`),
 * `filterTree` (SQL), индексного keyset-курсора `(pin, activity, desc)` и стабильного
 * offset-курсора по остальным осям (#856, #1319).
 */
export async function findProjectsPage(
  prisma: PrismaService,
  visibleWhere: Prisma.ProjectWhereInput,
  filter: ProjectListFilter,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<ProjectListRow[]> {
  if (filter.treeWhereSql || filter.pinUserId || filter.search) {
    const { rows } = await findProjectsPageBySql(
      prisma,
      filter,
      filter.treeWhereSql,
      cursor,
      limit,
    );
    return rows;
  }
  const base = visibleWhere;
  const sortBy = filter.sortBy ?? 'activity';
  const sortDir =
    filter.sortDir ?? (sortBy === 'activity' || sortBy === 'createdAt' ? 'desc' : 'asc');

  if (sortBy === 'activity' && sortDir === 'desc') {
    const baseAnd = Array.isArray(base.AND) ? base.AND : base.AND ? [base.AND] : [];
    const where: Prisma.ProjectWhereInput = { ...base };
    if (cursor?.kind === 'activity') {
      const at = new Date(cursor.at);
      const keyset: Prisma.ProjectWhereInput = {
        OR: [{ updatedAt: { lt: at } }, { updatedAt: at, id: { lt: cursor.id } }],
      };
      where.AND = [...baseAnd, keyset];
    }
    return prisma.project.findMany({
      select: projectListSelect,
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
  }

  const offset = cursor?.kind === 'offset' ? cursor.offset : 0;

  if (sortBy === 'stage' || sortBy === 'code') {
    return findProjectsByRawSort(
      prisma,
      base,
      sortBy,
      sortDir,
      filter.orderedStageIds,
      offset,
      limit,
    );
  }

  const orderBy: Prisma.ProjectOrderByWithRelationInput[] =
    sortBy === 'name'
      ? [{ name: sortDir }, { id: sortDir }]
      : sortBy === 'createdAt'
        ? [{ createdAt: sortDir }, { id: sortDir }]
        : sortBy === 'endDate'
          ? [{ endsAt: { sort: sortDir, nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'desc' }]
          : [{ updatedAt: sortDir }, { id: sortDir }];

  return prisma.project.findMany({
    select: projectListSelect,
    where: base,
    orderBy,
    skip: offset,
    take: limit + 1,
  });
}
