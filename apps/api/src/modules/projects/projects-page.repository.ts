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

/**
 * Запрашивает страницу журнала проектов с поддержкой `filterTree` (SQL),
 * быстрого keyset-курсора `(activity, desc)` и стабильного offset-курсора по остальным осям (#856, #1319).
 */
export async function findProjectsPage(
  prisma: PrismaService,
  visibleWhere: Prisma.ProjectWhereInput,
  filter: ProjectListFilter,
  cursor: ProjectListCursor | null,
  limit: number,
): Promise<ProjectListRow[]> {
  let base = visibleWhere;
  if (filter.treeWhereSql) {
    const visibleSql = buildProjectVisibleSql(filter);
    const matched = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p.id
      FROM projects p
      WHERE ${visibleSql} AND ${filter.treeWhereSql}
    `);
    if (matched.length === 0) return [];
    const matchedIds = matched.map((row) => row.id);
    const baseAnd = Array.isArray(base.AND) ? base.AND : base.AND ? [base.AND] : [];
    base = { AND: [...baseAnd, { id: { in: matchedIds } }] };
  }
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
