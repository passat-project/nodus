import { SYSTEM_FIELD_IDS } from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../../core/database/prisma.service.js';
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

/** Строит keyset-предикат для оси `(pin DESC, updated_at DESC, id DESC)`. */
function buildActivityKeysetSql(cursor: ProjectListCursor | null, withPins: boolean): Prisma.Sql {
  if (cursor?.kind !== 'activity') return Prisma.empty;
  const at = new Date(cursor.at);
  if (!withPins) {
    return Prisma.sql` AND ((p.updated_at < ${at}::timestamptz) OR (p.updated_at = ${at}::timestamptz AND p.id < ${cursor.id}::uuid))`;
  }
  if (cursor.pinnedAt) {
    const pinnedAt = new Date(cursor.pinnedAt);
    return Prisma.sql` AND (
      pin.pinned_at IS NULL
      OR pin.pinned_at < ${pinnedAt}::timestamptz
      OR (
        pin.pinned_at = ${pinnedAt}::timestamptz
        AND ((p.updated_at < ${at}::timestamptz) OR (p.updated_at = ${at}::timestamptz AND p.id < ${cursor.id}::uuid))
      )
    )`;
  }
  return Prisma.sql` AND (
    pin.pinned_at IS NULL
    AND ((p.updated_at < ${at}::timestamptz) OR (p.updated_at = ${at}::timestamptz AND p.id < ${cursor.id}::uuid))
  )`;
}

/** Выполняет фильтрацию, сортировку (с закреплёнными сверху), курсор и LIMIT в одном SQL-запросе. */
async function findProjectsPageBySql(
  prisma: PrismaService,
  filter: ProjectListFilter,
  treeWhereSql: Prisma.Sql | undefined,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<ProjectListRow[]> {
  const visibleSql = buildProjectVisibleSql(filter);
  const whereSql = treeWhereSql ? Prisma.sql`${visibleSql} AND (${treeWhereSql})` : visibleSql;
  const withPins = Boolean(filter.pinUserId);
  const pinJoinSql = filter.pinUserId
    ? Prisma.sql`LEFT JOIN project_pins pin ON pin.project_id = p.id AND pin.user_id = ${filter.pinUserId}::uuid`
    : Prisma.empty;
  const pinOrderSql = withPins
    ? Prisma.sql`(pin.pinned_at IS NOT NULL) DESC, pin.pinned_at DESC NULLS LAST, `
    : Prisma.empty;
  const sortBy = filter.sortBy ?? 'activity';
  const sortDir =
    filter.sortDir ?? (sortBy === 'activity' || sortBy === 'createdAt' ? 'desc' : 'asc');
  const take = limit + 1;
  let idRows: { id: string }[];

  if (sortBy === 'activity' && sortDir === 'desc') {
    const keysetSql = buildActivityKeysetSql(cursor, withPins);
    idRows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id
      FROM projects p
      ${pinJoinSql}
      WHERE ${whereSql}${keysetSql}
      ORDER BY ${pinOrderSql}p.updated_at DESC, p.id DESC
      LIMIT ${take}::int
    `);
  } else {
    const offset = cursor?.kind === 'offset' ? cursor.offset : 0;
    const orderBySql = buildProjectSqlOrderBy(sortBy, sortDir, filter.orderedStageIds);
    idRows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id
      FROM projects p
      ${pinJoinSql}
      WHERE ${whereSql}
      ORDER BY ${pinOrderSql}${orderBySql}
      OFFSET ${offset}::int
      LIMIT ${take}::int
    `);
  }

  if (idRows.length === 0) return [];
  const pageIds = idRows.map((row) => row.id);
  const rows = await prisma.project.findMany({
    select: projectListSelect,
    where: { id: { in: pageIds } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return pageIds
    .map((id) => byId.get(id))
    .filter((row): row is ProjectListRow => row !== undefined);
}

/**
 * Запрашивает страницу журнала проектов с поддержкой личных закреплений (`project_pins`),
 * `filterTree` (SQL), быстрого keyset-курсора `(pin, activity, desc)` и стабильного
 * offset-курсора по остальным осям (#856, #1319).
 */
export async function findProjectsPage(
  prisma: PrismaService,
  visibleWhere: Prisma.ProjectWhereInput,
  filter: ProjectListFilter,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<ProjectListRow[]> {
  if (filter.treeWhereSql || filter.pinUserId) {
    return findProjectsPageBySql(prisma, filter, filter.treeWhereSql, cursor, limit);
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
