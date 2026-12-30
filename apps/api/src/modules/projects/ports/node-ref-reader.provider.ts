import { Inject, Injectable } from '@nestjs/common';
import {
  NODE_LIMITS,
  SYSTEM_FIELD_IDS,
  systemFieldValue,
  type CustomFieldValues,
  type FilterGroup,
  type NodeKindIcon,
  type ProjectNodePreview,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import type { NodePathSegment, NodeRefInfo, NodeRefReader } from './node-ref-reader.port.js';
import { countMatchingNodes, filterMatchingNodeIds } from './project-filter-match.js';
import { PROJECT_READER, type ProjectActor, type ProjectReader } from './project-reader.port.js';

/**
 * Реализация read-порта узлов для ссылок атрибутов (Р5 #631): узел читается
 * из `project_nodes` (таблица модуля projects), видимость — через
 * существующий PROJECT_READER: проект узла обязан быть видим актёру
 * (открытый/участие/view_secret — критерий project-значений #52 Р13).
 */
@Injectable()
export class NodeRefReaderProvider implements NodeRefReader {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async refs(nodeIds: readonly string[], tx?: TransactionClient): Promise<NodeRefInfo[]> {
    if (nodeIds.length === 0) return [];
    const rows = await (tx ?? this.prisma).projectNode.findMany({
      where: { id: { in: [...nodeIds] } },
      select: { id: true, name: true, projectId: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      deleted: false,
      projectId: row.projectId,
    }));
  }

  /**
   * Полная цепочка папок от корня проекта до целевого узла `nodeId` включительно (#2068):
   * один рекурсивный запрос вверх по `parent_id` со строгой изоляцией `project_id`,
   * защитой от циклов (`visited_ids`) и лимитом глубины `NODE_LIMITS.depth`.
   */
  async pathOf(nodeId: string, tx?: TransactionClient): Promise<NodePathSegment[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<
      Array<{ id: string; name: string; icon: string | null }>
    >(
      Prisma.sql`
        WITH RECURSIVE chain AS (
          SELECT
            n.id,
            n.name,
            n.kind_id,
            n.parent_id,
            n.project_id,
            0 AS depth,
            ARRAY[n.id] AS visited_ids
          FROM project_nodes n
          WHERE n.id = ${nodeId}::uuid
          UNION ALL
          SELECT
            p.id,
            p.name,
            p.kind_id,
            p.parent_id,
            p.project_id,
            c.depth + 1,
            c.visited_ids || p.id
          FROM project_nodes p
          JOIN chain c ON p.id = c.parent_id
          WHERE p.project_id = c.project_id
            AND c.depth < ${NODE_LIMITS.depth - 1}
            AND NOT (p.id = ANY(c.visited_ids))
        )
        SELECT c.id, c.name, k.icon
        FROM chain c
        LEFT JOIN node_kinds k ON k.id = c.kind_id
        ORDER BY c.depth DESC
      `,
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      icon: (row.icon ?? null) as NodeKindIcon | null,
    }));
  }

  /** Вид папки по имени (#665): первый живой — имена видов не уникальны. */
  async kindIdByName(name: string): Promise<string | null> {
    const row = await this.prisma.nodeKind.findFirst({
      where: { name, archivedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async visibleFor(
    nodeId: string,
    viewer: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    return (await this.visibleForMany([nodeId], viewer)).has(nodeId);
  }

  async visibleForMany(
    nodeIds: readonly string[],
    viewer: { id: string; permissions: readonly string[] },
    opts: { fresh?: boolean } = {},
  ): Promise<ReadonlySet<string>> {
    if (nodeIds.length === 0) return new Set();
    const rows = await this.prisma.projectNode.findMany({
      where: { id: { in: [...new Set(nodeIds)] } },
      select: { id: true, projectId: true },
    });
    if (rows.length === 0) return new Set();
    const actor: ProjectActor = viewer;
    const scope = opts.fresh
      ? await this.projects.freshViewScopeFor(actor)
      : await this.projects.viewScopeFor(actor);
    const visible = new Set(scope.visibleProjectIds);
    return new Set(rows.filter((row) => visible.has(row.projectId)).map((row) => row.id));
  }

  /** Превью папки с проверкой видимости проекта (#1395): при скрытом/удалённом узле или
   *  выключенном модуле проектов возвращает `null` без оракула. */
  async findVisiblePreview(
    viewer: { id: string; permissions: readonly string[] },
    nodeId: string,
  ): Promise<ProjectNodePreview | null> {
    const row = await this.prisma.projectNode.findUnique({
      where: { id: nodeId },
      select: {
        id: true,
        projectId: true,
        name: true,
        description: true,
        code: true,
        customFields: true,
        project: { select: { name: true } },
        kind: { select: { name: true, icon: true, color: true } },
        parent: { select: { name: true } },
      },
    });
    if (!row) return null;
    const scope = await this.projects.viewScopeFor(viewer);
    if (!scope.visibleProjectIds.includes(row.projectId)) return null;
    const cf =
      row.customFields && typeof row.customFields === 'object' && !Array.isArray(row.customFields)
        ? (row.customFields as CustomFieldValues)
        : {};
    const attrCode = systemFieldValue(cf, SYSTEM_FIELD_IDS.nodeCode);
    const effectiveCode =
      typeof attrCode === 'string' && attrCode.trim() !== '' ? attrCode.trim() : (row.code ?? null);
    return {
      id: row.id,
      projectId: row.projectId,
      projectName: row.project.name,
      name: row.name,
      description: row.description ?? '',
      code: effectiveCode,
      kindName: row.kind?.name ?? null,
      kindIcon: (row.kind?.icon ?? null) as ProjectNodePreview['kindIcon'],
      kindColor: (row.kind?.color ?? null) as ProjectNodePreview['kindColor'],
      parentName: row.parent?.name ?? null,
    };
  }

  /** Число видимых актёру папок проектов, подходящих под `filterTree` (#1749). */
  async countMatchingFilter(ctx: FilterTreeEvalContext): Promise<number> {
    const scope = await this.projects.freshViewScopeFor(ctx.actor);
    return countMatchingNodes(this.prisma, scope.visibleProjectIds, ctx, {
      hiddenProjectIds: scope.hiddenProjectIds,
    });
  }

  /** Подмножество переданных `nodeIds`, видимых актёру и подходящих под `filterTree` (#1749). */
  async filterMatchingIds(
    nodeIds: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>> {
    if (nodeIds.length === 0) return new Set();
    const scope = await this.projects.freshViewScopeFor(ctx.actor);
    return filterMatchingNodeIds(this.prisma, scope.visibleProjectIds, nodeIds, ctx, {
      hiddenProjectIds: scope.hiddenProjectIds,
    });
  }
}
