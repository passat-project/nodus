import { Prisma } from '../../generated/prisma/client.js';

import type { PrismaService } from '../../core/database/prisma.service.js';
import {
  projectListSelect,
  type ProjectListCursor,
  type ProjectListRow,
} from './projects.repository.types.js';

/** Строка выборки ID вместе с точной микросекундной меткой закрепления из первого запроса. */
export interface ProjectPageIdRow {
  id: string;
  pinned_at: string | null;
}

/** ISO-строка `pinned_at` с микросекундами PostgreSQL (исключает потери на keyset-границе). */
export const PINNED_AT_ISO_SQL = Prisma.sql`to_char(pin.pinned_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Гидрирует отобранные ID в `ProjectListRow` с сохранением исходного порядка и карты `pinnedAt`. */
export async function hydrateProjectRows(
  prisma: PrismaService,
  idRows: readonly ProjectPageIdRow[],
): Promise<{ rows: ProjectListRow[]; pinnedAtMap: Map<string, string> }> {
  if (idRows.length === 0) return { rows: [], pinnedAtMap: new Map() };
  const pageIds = idRows.map((row) => row.id);
  const pinnedAtMap = new Map<string, string>();
  for (const row of idRows) {
    if (row.pinned_at) pinnedAtMap.set(row.id, row.pinned_at);
  }
  const rows = await prisma.project.findMany({
    select: projectListSelect,
    where: { id: { in: pageIds } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    rows: pageIds
      .map((id) => byId.get(id))
      .filter((row): row is ProjectListRow => row !== undefined),
    pinnedAtMap,
  };
}

/**
 * Индексная двухшаговая выборка оси `(activity, desc)` с закреплёнными проектами сверху:
 * - страница 2+ (`cursor.pinnedAt === null`) сразу читает `projects` по индексу с `NOT EXISTS`;
 * - первая страница / закреплённый курсор сначала добирает строки по `project_pins_user_id_pinned_at_idx`
 *   (возвращая `(id, pinned_at)` атомарно из одного SELECT), а остаток `LIMIT` — индексным сканом
 *   по `projects` с исключением `NOT EXISTS` и уже выбранных `pinnedIds` (без дублей при откреплении).
 */
export async function findActivityPageWithPins(
  prisma: PrismaService,
  whereSql: Prisma.Sql,
  pinUserId: string,
  cursor: ProjectListCursor | null,
  take: number,
): Promise<ProjectPageIdRow[]> {
  const notPinnedSql = Prisma.sql`NOT EXISTS (
    SELECT 1 FROM project_pins pin
    WHERE pin.project_id = p.id AND pin.user_id = ${pinUserId}::uuid
  )`;

  if (cursor?.kind === 'activity' && !cursor.pinnedAt) {
    const at = new Date(cursor.at);
    return prisma.$queryRaw<ProjectPageIdRow[]>(Prisma.sql`
      SELECT p.id, NULL::text AS pinned_at
      FROM projects p
      WHERE ${whereSql}
        AND ${notPinnedSql}
        AND ((p.updated_at < ${at}::timestamptz) OR (p.updated_at = ${at}::timestamptz AND p.id < ${cursor.id}::uuid))
      ORDER BY p.updated_at DESC, p.id DESC
      LIMIT ${take}::int
    `);
  }

  const pinnedCursorSql =
    cursor?.kind === 'activity' && cursor.pinnedAt
      ? (() => {
          const at = new Date(cursor.at);
          return Prisma.sql`AND (
            pin.pinned_at < ${cursor.pinnedAt}::timestamptz
            OR (
              pin.pinned_at = ${cursor.pinnedAt}::timestamptz
              AND ((p.updated_at < ${at}::timestamptz) OR (p.updated_at = ${at}::timestamptz AND p.id < ${cursor.id}::uuid))
            )
          )`;
        })()
      : Prisma.empty;

  const pinnedRows = await prisma.$queryRaw<ProjectPageIdRow[]>(Prisma.sql`
    SELECT p.id, ${PINNED_AT_ISO_SQL} AS pinned_at
    FROM project_pins pin
    JOIN projects p ON p.id = pin.project_id
    WHERE pin.user_id = ${pinUserId}::uuid
      AND ${whereSql}
      ${pinnedCursorSql}
    ORDER BY pin.pinned_at DESC, p.updated_at DESC, p.id DESC
    LIMIT ${take}::int
  `);

  const remaining = take - pinnedRows.length;
  if (remaining <= 0) return pinnedRows;

  const pinnedIds = pinnedRows.map((row) => row.id);
  const excludePinnedSql =
    pinnedIds.length > 0 ? Prisma.sql`AND NOT (p.id = ANY(${pinnedIds}::uuid[]))` : Prisma.empty;
  const unpinnedRows = await prisma.$queryRaw<ProjectPageIdRow[]>(Prisma.sql`
    SELECT p.id, NULL::text AS pinned_at
    FROM projects p
    WHERE ${whereSql}
      AND ${notPinnedSql}
      ${excludePinnedSql}
    ORDER BY p.updated_at DESC, p.id DESC
    LIMIT ${remaining}::int
  `);
  return [...pinnedRows, ...unpinnedRows];
}
