import { SYSTEM_FIELD_IDS } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../core/database/prisma.service.js';
import { projectListSelect, type ProjectListRow } from './projects.repository.types.js';

/**
 * Серверная сортировка журнала проектов по вычисляемым осям (#856):
 * - `stage` — по порядку стадий из каталога `PROJECT_WORKFLOW_BRIDGE` через
 *   PostgreSQL `array_position` (I3: без SQL-JOIN к таблицам `workflows`);
 * - `code` — по строковому значению JSONB-атрибута «Шифр» (`SYSTEM_FIELD_IDS.projectCode`),
 *   пустые шифры всегда внизу независимо от направления сортировки.
 *
 * Видимость и все фильтры применяются заранее единым `visibleWhere` (I8),
 * здесь упорядочиваются только уже разрешённые `id`.
 */
export async function findProjectsByRawSort(
  prisma: PrismaService,
  base: Prisma.ProjectWhereInput,
  sortBy: 'stage' | 'code',
  sortDir: 'asc' | 'desc',
  orderedStageIds: readonly string[] | undefined,
  offset: number,
  limit: number,
): Promise<ProjectListRow[]> {
  const matched = await prisma.project.findMany({
    where: base,
    select: { id: true },
  });
  if (matched.length === 0) return [];
  const matchedIds = matched.map((row) => row.id);
  const take = limit + 1;
  let idRows: { id: string }[];

  if (sortBy === 'stage') {
    const stages = [...(orderedStageIds ?? [])];
    idRows =
      sortDir === 'asc'
        ? await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id
            FROM projects
            WHERE id = ANY(${matchedIds}::uuid[])
            ORDER BY COALESCE(array_position(${stages}::uuid[], stage_id), 2147483647) ASC,
                     updated_at DESC,
                     id DESC
            OFFSET ${offset}
            LIMIT ${take}
          `)
        : await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id
            FROM projects
            WHERE id = ANY(${matchedIds}::uuid[])
            ORDER BY COALESCE(array_position(${stages}::uuid[], stage_id), -1) DESC,
                     updated_at DESC,
                     id DESC
            OFFSET ${offset}
            LIMIT ${take}
          `);
  } else {
    const codeKey = SYSTEM_FIELD_IDS.projectCode;
    idRows =
      sortDir === 'asc'
        ? await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id
            FROM projects
            WHERE id = ANY(${matchedIds}::uuid[])
            ORDER BY CASE WHEN NULLIF(BTRIM(custom_fields->>${codeKey}), '') IS NULL THEN 1 ELSE 0 END ASC,
                     LOWER(COALESCE(NULLIF(BTRIM(custom_fields->>${codeKey}), ''), '')) ASC,
                     name ASC,
                     id ASC
            OFFSET ${offset}
            LIMIT ${take}
          `)
        : await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id
            FROM projects
            WHERE id = ANY(${matchedIds}::uuid[])
            ORDER BY CASE WHEN NULLIF(BTRIM(custom_fields->>${codeKey}), '') IS NULL THEN 1 ELSE 0 END ASC,
                     LOWER(COALESCE(NULLIF(BTRIM(custom_fields->>${codeKey}), ''), '')) DESC,
                     name ASC,
                     id ASC
            OFFSET ${offset}
            LIMIT ${take}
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
