import { normalizeNodeKindConfig, type FolderIndicatorDef } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  BiAncestorSpec,
  BiCfDef,
  BiEntitySqlSpec,
  BiIndicatorSpec,
} from '../../../core/lists/bi-query-sql.js';

/** Определяет BI-тип значения показателя папки по его определению и карте кастомных полей. */
function indicatorKindOf(
  ind: FolderIndicatorDef,
  cfDefs: ReadonlyMap<string, BiCfDef>,
): BiIndicatorSpec['kind'] {
  if (ind.kind === 'pointer') {
    if (ind.source.extract.kind === 'deadline') return 'date';
    if (ind.source.extract.kind === 'field') {
      const cf = cfDefs.get(ind.source.extract.fieldId);
      if (cf?.type === 'number' || cf?.type === 'duration' || cf?.type === 'money') return 'number';
      if (cf?.type === 'bool') return 'boolean';
      if (cf?.type === 'date' || cf?.type === 'datetime') return 'date';
    }
    return 'text';
  }
  if (ind.aggregate.fn === 'all' || ind.aggregate.fn === 'any') return 'boolean';
  return 'number';
}

/** Загружает кастомные поля, показатели видов папок (`ind.*`) и виды предков (`ancestor.*`). */
export async function loadProjectAndFolderMeta(prisma: PrismaService): Promise<{
  cfDefs: Map<string, BiCfDef>;
  indicatorDefs: Map<string, BiIndicatorSpec>;
  ancestorDefs: Map<string, BiAncestorSpec>;
}> {
  const [fields, kinds] = await Promise.all([
    prisma.fieldDefinition.findMany({ select: { id: true, name: true, type: true }, take: 200 }),
    prisma.nodeKind.findMany({
      where: { archivedAt: null },
      select: { id: true, name: true, config: true },
      orderBy: { name: 'asc' },
      take: 100,
    }),
  ]);
  const cfDefs = new Map(
    fields.map((r) => [r.id, { id: r.id, name: r.name, type: r.type as BiCfDef['type'] }]),
  );
  const indicatorDefs = new Map<string, BiIndicatorSpec>();
  const ancestorDefs = new Map<string, BiAncestorSpec>();
  for (const nk of kinds) {
    ancestorDefs.set(nk.id, { kindId: nk.id, name: `Выше: ${nk.name}` });
    const cfg = normalizeNodeKindConfig(nk.config);
    for (const ind of cfg.indicators) {
      indicatorDefs.set(ind.id, {
        id: ind.id,
        name: `${nk.name}: ${ind.name}`,
        kind: indicatorKindOf(ind, cfDefs),
      });
    }
  }
  return { cfDefs, indicatorDefs, ancestorDefs };
}

/** SQL-спецификация сущности `projects`. */
export function buildProjectsSqlSpec(cfDefs: ReadonlyMap<string, BiCfDef>): BiEntitySqlSpec {
  return {
    entity: 'projects',
    label: 'Проекты',
    fromSql: Prisma.sql`
      "projects" p
      LEFT JOIN "project_types" pt ON pt."id" = p."type_id"
      LEFT JOIN "project_groups" pg ON pg."id" = p."portfolio_id"
      LEFT JOIN "users" u_mgr ON u_mgr."id" = p."manager_id"
    `,
    idExpr: Prisma.sql`p."id"`,
    titleExpr: Prisma.sql`p."name"`,
    subtitleExpr: Prisma.sql`COALESCE(pt."name", '')`,
    dateExpr: Prisma.sql`p."created_at"`,
    drilldownEntityKind: 'project',
    columns: {
      name: {
        key: 'name',
        label: 'Название',
        type: 'text',
        expr: Prisma.sql`p."name"`,
        groupable: false,
        aggregatable: false,
      },
      status: {
        key: 'status',
        label: 'Статус',
        type: 'enum',
        expr: Prisma.sql`p."status"`,
        groupable: true,
        aggregatable: false,
      },
      typeId: {
        key: 'typeId',
        label: 'Тип проекта',
        type: 'enum',
        expr: Prisma.sql`p."type_id"`,
        labelExpr: Prisma.sql`COALESCE(pt."name", 'Без типа')`,
        groupable: true,
        aggregatable: false,
      },
      portfolioId: {
        key: 'portfolioId',
        label: 'Портфель',
        type: 'enum',
        expr: Prisma.sql`p."portfolio_id"`,
        labelExpr: Prisma.sql`COALESCE(pg."name", 'Без портфеля')`,
        groupable: true,
        aggregatable: false,
      },
      managerId: {
        key: 'managerId',
        label: 'Руководитель (ГИП)',
        type: 'user',
        expr: Prisma.sql`p."manager_id"`,
        labelExpr: Prisma.sql`COALESCE(u_mgr."display_name", 'Не назначен')`,
        groupable: true,
        aggregatable: false,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Дата создания',
        type: 'date',
        expr: Prisma.sql`p."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`p."custom_fields"`,
    cfDefs,
  };
}

/** SQL-спецификация сущности `folders` (узлы структуры проекта с `ind.*`, `ancestor.*` и `cf.*`). */
export function buildFoldersSqlSpec(
  cfDefs: ReadonlyMap<string, BiCfDef>,
  indicatorDefs?: ReadonlyMap<string, BiIndicatorSpec>,
  ancestorDefs?: ReadonlyMap<string, BiAncestorSpec>,
): BiEntitySqlSpec {
  // Рекурсивный подзапрос `anc` вычисляет карту ближайших предков по виду папки в рамках каждого проекта.
  return {
    entity: 'folders',
    label: 'Папки и комплекты',
    fromSql: Prisma.sql`
      "project_nodes" n
      INNER JOIN "projects" p ON p."id" = n."project_id"
      LEFT JOIN "node_kinds" nk ON nk."id" = n."kind_id"
      LEFT JOIN (
        WITH RECURSIVE tree AS (
          SELECT
            pn."id", pn."project_id", pn."kind_id", pn."name",
            0 AS depth, ARRAY[pn."id"] AS visited_ids, '{}'::jsonb AS ancestor_map
          FROM "project_nodes" pn
          WHERE pn."parent_id" IS NULL
          UNION ALL
          SELECT
            c."id", c."project_id", c."kind_id", c."name",
            t.depth + 1, t.visited_ids || c."id",
            t.ancestor_map || jsonb_build_object(
              t."kind_id"::text, jsonb_build_object('id', t."id"::text, 'name', t."name")
            )
          FROM "project_nodes" c
          JOIN tree t ON c."parent_id" = t."id" AND c."project_id" = t."project_id"
          WHERE t.depth < 32 AND NOT (c."id" = ANY(t.visited_ids))
        )
        SELECT "id", ancestor_map FROM tree
      ) anc ON anc."id" = n."id"
    `,
    idExpr: Prisma.sql`n."id"`,
    titleExpr: Prisma.sql`n."name"`,
    subtitleExpr: Prisma.sql`COALESCE(p."name", '')`,
    dateExpr: Prisma.sql`n."created_at"`,
    drilldownEntityKind: 'project',
    columns: {
      name: {
        key: 'name',
        label: 'Название папки',
        type: 'text',
        expr: Prisma.sql`n."name"`,
        groupable: false,
        aggregatable: false,
      },
      kindId: {
        key: 'kindId',
        label: 'Вид папки',
        type: 'enum',
        expr: Prisma.sql`n."kind_id"`,
        labelExpr: Prisma.sql`COALESCE(nk."name", 'Папка')`,
        groupable: true,
        aggregatable: false,
      },
      projectId: {
        key: 'projectId',
        label: 'Проект',
        type: 'project',
        expr: Prisma.sql`n."project_id"`,
        labelExpr: Prisma.sql`p."name"`,
        groupable: true,
        aggregatable: false,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Дата создания',
        type: 'date',
        expr: Prisma.sql`n."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`n."custom_fields"`,
    cfDefs,
    indicatorColumn: Prisma.sql`n."indicator_values"`,
    indicatorDefs,
    ancestorColumn: Prisma.sql`anc."ancestor_map"`,
    ancestorDefs,
  };
}
