import {
  ErrorCode,
  extractActorTokens,
  SYSTEM_FIELD_IDS,
  type AuthUser,
  type FilterGroup,
  type FilterOp,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  expandActorIds,
  filterTreeSql,
  type FilterSqlSpec,
} from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef, ListIndicatorDef } from '../../core/lists/list-ext-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import {
  filterTreeHasCustomField,
  filterTreeHasField,
} from '../../core/ports/filter-tree-eval.port.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import type { ProjectWorkflowBridge } from '../workflows/ports/project-workflow-bridge.port.js';

/**
 * Единые SQL-спецификации универсального фильтра `FilterGroup` (#1319)
 * для Проектов (`entity = 'project'`) и Папок проекта (`entity = 'folder'`).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stageBatchKey(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(',');
}

function invalidField(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'Filter field is not applicable',
    { field, reason },
    422,
  );
}

/** Собирает уникальные строковые ID стадий из правил по полю `stage` (для разворота копий маршрута). */
export function collectStageIdsFromTrees(
  trees: ReadonlyArray<FilterGroup | null | undefined>,
): string[] {
  const ids = new Set<string>();
  const collect = (field: string, value: unknown): void => {
    if (field !== 'stage' || value === undefined) return;
    if (typeof value === 'string') {
      if (UUID_RE.test(value)) ids.add(value);
    } else if (Array.isArray(value)) {
      for (const el of value) {
        if (typeof el === 'string' && UUID_RE.test(el)) ids.add(el);
      }
    }
  };
  const visit = (items: FilterGroup['items']): void => {
    for (const item of items) {
      if (item.kind === 'rule') collect(item.field, item.value);
      else visit(item.items);
    }
  };
  for (const tree of trees) {
    if (tree) visit(tree.items);
  }
  return [...ids];
}

/** Собирает уникальные батчи валидных UUID стадий по правилам (один вызов `expand` на правило `in` вместо поштучного цикла). */
export function collectStageBatchesFromTrees(
  trees: ReadonlyArray<FilterGroup | null | undefined>,
): Map<string, string[]> {
  const batches = new Map<string, string[]>();
  const addBatch = (ids: string[]): void => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const key = stageBatchKey(unique);
    if (!batches.has(key)) batches.set(key, unique);
  };
  const visit = (items: FilterGroup['items']): void => {
    for (const item of items) {
      if (item.kind === 'group') {
        visit(item.items);
        continue;
      }
      if (item.field !== 'stage') continue;
      if (typeof item.value === 'string' && UUID_RE.test(item.value)) {
        addBatch([item.value]);
      } else if (Array.isArray(item.value)) {
        const valid = item.value.filter(
          (el): el is string => typeof el === 'string' && UUID_RE.test(el),
        );
        if (valid.length > 0 && valid.length === item.value.length) addBatch(valid);
      }
    }
  };
  for (const tree of trees) {
    if (tree) visit(tree.items);
  }
  return batches;
}

/** SQL-условие по стадии проекта с учётом копий стадий (`sourceStageId`, #38 п.14). */
function projectStageSql(
  op: FilterOp,
  value: unknown,
  expandedStages?: ReadonlyMap<string, readonly string[]>,
): Prisma.Sql {
  if (op === 'empty') return Prisma.sql`(p.stage_id IS NULL)`;
  if (op === 'not_empty') return Prisma.sql`(p.stage_id IS NOT NULL)`;
  if (op === 'eq' || op === 'ne') {
    if (typeof value !== 'string') invalidField('stage', 'value_type_mismatch');
    if (!UUID_RE.test(value)) invalidField('stage', 'invalid_uuid');
    const ids = [...(expandedStages?.get(value) ?? [value])];
    const hit = Prisma.sql`(p.stage_id = ANY(${ids}::uuid[]))`;
    return op === 'eq' ? hit : Prisma.sql`(p.stage_id IS NULL OR NOT ${hit})`;
  }
  if (op === 'in' || op === 'not_in') {
    if (!Array.isArray(value)) invalidField('stage', 'value_type_mismatch');
    const raw: string[] = [];
    for (const el of value) {
      if (typeof el !== 'string') invalidField('stage', 'value_type_mismatch');
      if (!UUID_RE.test(el)) invalidField('stage', 'invalid_uuid');
      raw.push(el);
    }
    if (raw.length === 0) return op === 'in' ? Prisma.sql`false` : Prisma.sql`true`;
    const batch = expandedStages?.get(stageBatchKey(raw));
    const ids = batch
      ? [...batch]
      : [...new Set(raw.flatMap((id) => expandedStages?.get(id) ?? [id]))];
    const hit = Prisma.sql`(p.stage_id = ANY(${ids}::uuid[]))`;
    return op === 'in' ? hit : Prisma.sql`(p.stage_id IS NULL OR NOT ${hit})`;
  }
  invalidField('stage', 'op_not_supported');
}

/** SQL-условие по признаку архивации проекта (`archived_at IS NOT NULL`). */
function projectArchivedSql(op: FilterOp, value: unknown): Prisma.Sql {
  if (op === 'empty') return Prisma.sql`(p.archived_at IS NULL)`;
  if (op === 'not_empty') return Prisma.sql`(p.archived_at IS NOT NULL)`;
  if (op === 'eq' || op === 'ne') {
    if (typeof value !== 'boolean') invalidField('archived', 'value_type_mismatch');
    const wantArchived = op === 'eq' ? value : !value;
    return wantArchived
      ? Prisma.sql`(p.archived_at IS NOT NULL)`
      : Prisma.sql`(p.archived_at IS NULL)`;
  }
  invalidField('archived', 'op_not_supported');
}

/** SQL-условие по участникам проекта (`project_participants`) с поддержкой `ActorToken`. */
function projectParticipantSql(
  op: FilterOp,
  value: unknown,
  resolved: Parameters<typeof expandActorIds>[1],
): Prisma.Sql {
  if (op === 'empty') {
    return Prisma.sql`NOT EXISTS (SELECT 1 FROM project_participants pp WHERE pp.project_id = p.id)`;
  }
  if (op === 'not_empty') {
    return Prisma.sql`EXISTS (SELECT 1 FROM project_participants pp WHERE pp.project_id = p.id)`;
  }
  if (op === 'eq' || op === 'in') {
    const ids = expandActorIds(value, resolved, false, 'participant');
    if (ids.length === 0) return Prisma.sql`false`;
    return Prisma.sql`EXISTS (
      SELECT 1 FROM project_participants pp
      WHERE pp.project_id = p.id AND pp.user_id = ANY(${ids}::uuid[])
    )`;
  }
  if (op === 'ne' || op === 'not_in') {
    const ids = expandActorIds(value, resolved, false, 'participant');
    if (ids.length === 0) return Prisma.sql`true`;
    return Prisma.sql`NOT EXISTS (
      SELECT 1 FROM project_participants pp
      WHERE pp.project_id = p.id AND pp.user_id = ANY(${ids}::uuid[])
    )`;
  }
  invalidField('participant', 'op_not_supported');
}

/** SQL-спецификация универсального фильтра для Проектов (`entity = 'project'`). */
export function projectFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  expandedStages?: ReadonlyMap<string, readonly string[]>,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  return {
    cfColumn: Prisma.sql`p.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    fields: {
      code: {
        kind: 'text',
        expr: Prisma.sql`(p.custom_fields ->> ${SYSTEM_FIELD_IDS.projectCode})`,
      },
      name: { kind: 'text', expr: Prisma.sql`p.name` },
      type: { kind: 'uuid', expr: Prisma.sql`p.type_id` },
      stage: {
        kind: 'custom_sql',
        build: (op, value) => projectStageSql(op, value, expandedStages),
      },
      portfolio: { kind: 'uuid', expr: Prisma.sql`p.portfolio_id` },
      archived: {
        kind: 'custom_sql',
        build: (op, value) => projectArchivedSql(op, value),
      },
      manager: { kind: 'actor', expr: Prisma.sql`p.manager_id` },
      participant: {
        kind: 'custom_sql',
        build: (op, value, resolved) => projectParticipantSql(op, value, resolved),
      },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`p.created_at` },
    },
  };
}

/** SQL-спецификация универсального фильтра для Папок проекта (`entity = 'folder'`). */
export function folderFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  indicatorDefs?: ReadonlyMap<string, ListIndicatorDef>,
  ancestorKindIds?: ReadonlySet<string>,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  return {
    cfColumn: Prisma.sql`n.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    indicatorColumn: Prisma.sql`n.indicator_values`,
    ...(indicatorDefs ? { indicatorDefs } : {}),
    ancestorColumn: Prisma.sql`t.ancestor_map`,
    ...(ancestorKindIds ? { ancestorKindIds } : {}),
    fields: {
      name: { kind: 'text', expr: Prisma.sql`n.name` },
      kind: { kind: 'uuid', expr: Prisma.sql`n.kind_id` },
      project: { kind: 'uuid', expr: Prisma.sql`n.project_id` },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`n.created_at` },
    },
  };
}

/** Проверяет наличие `expandStageIdsBySource` у моста, не отрывая метод от объекта (#1763). */
export function hasStageExpander(
  bridge: ProjectWorkflowBridge | undefined,
): bridge is ProjectWorkflowBridge &
  Required<Pick<ProjectWorkflowBridge, 'expandStageIdsBySource'>> {
  return typeof bridge?.expandStageIdsBySource === 'function';
}

/** Резолвит `viewId` + `filterTree` в параметризованное SQL-условие `WHERE` для списка проектов (#1319). */
export async function buildProjectTreeWhereSql(
  user: AuthUser,
  query: { viewId?: string; filterTree?: FilterGroup },
  deps: {
    savedViews?: SavedViewReader;
    customFields?: CustomFieldRegistry;
    actorResolver?: FilterActorResolver;
    workflowBridge?: ProjectWorkflowBridge;
    /** Скрытые секретные проекты актёра для маскирования `cf.*` типа `project` (#1749). */
    hiddenProjectIds?: readonly string[];
    /** Ленивый загрузчик скрытых секретных проектов — вызывается только при наличии правил `cf.*`. */
    loadHiddenProjectIds?: () => Promise<readonly string[]>;
  },
): Promise<{ sql?: Prisma.Sql; hasArchivedRule: boolean }> {
  const now = new Date();
  const viewTree: FilterGroup | null =
    query.viewId && deps.savedViews
      ? await deps.savedViews.resolveFilterTree(query.viewId, 'project', user)
      : null;
  const trees = [viewTree, query.filterTree];
  const hasArchivedRule = trees.some((tree) => filterTreeHasField(tree, 'archived'));
  const needsHidden = trees.some((tree) => filterTreeHasCustomField(tree));
  const tokens = extractActorTokens(trees);
  const stageBatches = collectStageBatchesFromTrees(trees);
  const workflowBridge = deps.workflowBridge;
  const [defsList, resolvedActors, expandedEntries, hiddenProjectIds] = await Promise.all([
    deps.customFields ? deps.customFields.definitions() : Promise.resolve([]),
    tokens.length > 0 && deps.actorResolver
      ? deps.actorResolver.resolveTokens(user, tokens)
      : Promise.resolve(EMPTY_RESOLVED_ACTORS),
    // Вызываем строго как метод `workflowBridge`, чтобы сохранить контекст `this` у провайдера (#1763).
    stageBatches.size > 0 && hasStageExpander(workflowBridge)
      ? Promise.all(
          [...stageBatches.entries()].map(
            async ([key, ids]) => [key, await workflowBridge.expandStageIdsBySource(ids)] as const,
          ),
        )
      : Promise.resolve([]),
    deps.hiddenProjectIds
      ? Promise.resolve(deps.hiddenProjectIds)
      : needsHidden && deps.loadHiddenProjectIds
        ? deps.loadHiddenProjectIds()
        : Promise.resolve([]),
  ]);
  const spec = projectFilterSqlSpec(
    new Map(defsList.map((d) => [d.id, d])),
    new Map(expandedEntries),
    hiddenProjectIds,
  );
  const parts: Prisma.Sql[] = [];
  if (viewTree) {
    parts.push(
      filterTreeSql(viewTree, spec, resolvedActors, now, { tolerateUnknownCustomFields: true }),
    );
  }
  if (query.filterTree) {
    parts.push(
      filterTreeSql(query.filterTree, spec, resolvedActors, now, {
        tolerateUnknownCustomFields: false,
      }),
    );
  }
  return {
    ...(parts.length > 0 ? { sql: Prisma.join(parts, ' AND ') } : {}),
    hasArchivedRule,
  };
}
