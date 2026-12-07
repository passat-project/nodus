import {
  type ConditionPredicate,
  type CustomFieldValue,
  type FolderIndicatorDef,
  type FolderIndicatorTaskOrder,
  type FolderIndicatorValue,
} from '@nodus/contracts';

import type { StageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import type { FolderIndicatorRegistrySource } from '../../registries/ports/registry-formula-values.port.js';
import type { FolderIndicatorTaskSource } from '../../tasks/ports/task-formula-values.port.js';
import type {
  FolderFieldDefs,
  FolderPredicateRow,
  FolderStageIndex,
} from '../../workflows/ports/folder-workflow-bridge.port.js';
import {
  evalFieldAggregate,
  evalSystemNumericAggregate,
  extractFieldValue,
} from './folder-indicator-aggregate.js';

/** Справочник метаданных стадии для подписи и цвета показателя-указателя. */
export interface FolderStageMeta {
  name: string;
  color: string | null;
}

/** Входные данные вычисления показателей одной папки (без I/O). */
export interface FolderIndicatorEvalContext {
  tasks: readonly FolderIndicatorTaskSource[];
  registryRows: ReadonlyMap<string, readonly FolderIndicatorRegistrySource[]>;
  stageFlags: StageFlagIndex;
  stageIndex: FolderStageIndex;
  stageMeta: ReadonlyMap<string, FolderStageMeta>;
  defs: FolderFieldDefs;
  predicatePasses: (
    row: FolderPredicateRow,
    predicate: ConditionPredicate,
    stageIndex: FolderStageIndex,
    defs: FolderFieldDefs,
  ) => boolean;
}

/**
 * Чистый вычислитель одного показателя папки (#865, ADR-0042):
 * указатель (`pointer`) или сводка (`summary`) по открытым задачам папки
 * либо строкам реестра в рамке папки. Детерминирован (tie-break по id).
 */
export function evaluateFolderIndicator(
  def: FolderIndicatorDef,
  ctx: FolderIndicatorEvalContext,
): FolderIndicatorValue | null {
  if (def.kind === 'pointer') {
    return def.source.kind === 'folder_tasks'
      ? evalTaskPointer(def, def.source, ctx)
      : evalRegistryPointer(def, def.source, ctx);
  }
  return evalSummary(def, ctx);
}

function toTaskPredicateRow(task: FolderIndicatorTaskSource): FolderPredicateRow {
  return {
    kind: 'task',
    id: task.id,
    name: task.title,
    typeId: task.typeId,
    stageId: task.stageId,
    values: task.customFields,
  };
}

function toRegistryPredicateRow(row: FolderIndicatorRegistrySource): FolderPredicateRow {
  return {
    kind: 'registry_row',
    id: row.id,
    name: row.number ?? row.id,
    typeId: null,
    stageId: null,
    values: row.customFields,
  };
}

function matchesAll(
  row: FolderPredicateRow,
  predicates: readonly ConditionPredicate[],
  ctx: FolderIndicatorEvalContext,
): boolean {
  return predicates.every((p) => ctx.predicatePasses(row, p, ctx.stageIndex, ctx.defs));
}

function stageOutcomeOf(
  task: FolderIndicatorTaskSource,
  ctx: FolderIndicatorEvalContext,
): string | null {
  return ctx.stageIndex.stages.get(task.typeId)?.get(task.stageId)?.outcome ?? null;
}

function filterOpenTasks(
  tasks: readonly FolderIndicatorTaskSource[],
  typeIds: readonly string[],
  where: readonly ConditionPredicate[],
  ctx: FolderIndicatorEvalContext,
): FolderIndicatorTaskSource[] {
  const allowedTypes = typeIds.length > 0 ? new Set(typeIds) : null;
  return tasks.filter((task) => {
    // Отменённые задачи не считаются (ADR-0042, unified-model §11).
    if (stageOutcomeOf(task, ctx) === 'cancelled') return false;
    if (allowedTypes && !allowedTypes.has(task.typeId)) return false;
    if (where.length === 0) return true;
    return matchesAll(toTaskPredicateRow(task), where, ctx);
  });
}

function compareTasks(
  a: FolderIndicatorTaskSource,
  b: FolderIndicatorTaskSource,
  order: FolderIndicatorTaskOrder,
): number {
  const tieDesc = () => b.number - a.number || b.id.localeCompare(a.id);
  const tieAsc = () => a.number - b.number || a.id.localeCompare(b.id);
  switch (order) {
    case 'newest':
      return b.createdAt.getTime() - a.createdAt.getTime() || tieDesc();
    case 'oldest':
      return a.createdAt.getTime() - b.createdAt.getTime() || tieAsc();
    case 'nearest_deadline': {
      const da = a.deadline?.getTime() ?? Number.POSITIVE_INFINITY;
      const db = b.deadline?.getTime() ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return b.createdAt.getTime() - a.createdAt.getTime() || tieDesc();
    }
    case 'latest_issued': {
      const ia = (a.resultIssuedAt ?? a.stateChangedAt).getTime();
      const ib = (b.resultIssuedAt ?? b.stateChangedAt).getTime();
      return ib - ia || b.updatedAt.getTime() - a.updatedAt.getTime() || tieDesc();
    }
    case 'latest_updated':
      return b.updatedAt.getTime() - a.updatedAt.getTime() || tieDesc();
  }
}

function evalTaskPointer(
  def: Extract<FolderIndicatorDef, { kind: 'pointer' }>,
  source: Extract<
    Extract<FolderIndicatorDef, { kind: 'pointer' }>['source'],
    { kind: 'folder_tasks' }
  >,
  ctx: FolderIndicatorEvalContext,
): FolderIndicatorValue | null {
  const filtered = filterOpenTasks(ctx.tasks, source.typeIds, def.where, ctx);
  if (filtered.length === 0) return null;

  const isIssued = (task: FolderIndicatorTaskSource) =>
    ctx.stageFlags.issuedStageIds.has(task.stageId);
  const isActive = (task: FolderIndicatorTaskSource) =>
    !isIssued(task) && task.systemState !== 'closed';

  let bucket: FolderIndicatorTaskSource[];
  let effectiveOrder: FolderIndicatorTaskOrder = source.order;
  switch (source.mode) {
    case 'active_or_issued': {
      const active = filtered.filter(isActive);
      if (active.length > 0) {
        bucket = active;
      } else {
        bucket = filtered.filter(isIssued);
        effectiveOrder =
          source.issuedOrder ?? (source.order === 'newest' ? 'latest_issued' : source.order);
      }
      break;
    }
    case 'active_only':
      bucket = filtered.filter(isActive);
      break;
    case 'issued_only':
      bucket = filtered.filter(isIssued);
      break;
    case 'any_non_cancelled':
      bucket = filtered;
      break;
  }

  if (bucket.length === 0) return null;
  const sorted = [...bucket].sort((a, b) => compareTasks(a, b, effectiveOrder));
  const winner = sorted[0]!;
  const meta = ctx.stageMeta.get(winner.stageId);
  const winnerIssued = isIssued(winner);

  let v: string | number | boolean | CustomFieldValue | null = null;
  switch (source.extract.kind) {
    case 'stage':
      v = winner.stageId;
      break;
    case 'task_ref':
      v = winner.title;
      break;
    case 'deadline':
      v = winner.deadline ? winner.deadline.toISOString() : null;
      break;
    case 'assignee':
      v = winner.assigneeId;
      break;
    case 'field': {
      const fieldDef = ctx.defs.get(source.extract.fieldId);
      v = extractFieldValue(winner.customFields[source.extract.fieldId], fieldDef);
      break;
    }
  }

  return {
    kind: 'pointer_task',
    v,
    taskId: winner.id,
    taskNumber: winner.number,
    taskTitle: winner.title,
    stageId: winner.stageId,
    stageName: meta?.name ?? '',
    stageColor: meta?.color ?? null,
    systemState: winner.systemState,
    outcome: stageOutcomeOf(winner, ctx),
    resultIssued: winnerIssued,
    assigneeId: winner.assigneeId,
    deadline: winner.deadline ? winner.deadline.toISOString() : null,
    extraCount: Math.max(0, sorted.length - 1),
  };
}

function evalRegistryPointer(
  def: Extract<FolderIndicatorDef, { kind: 'pointer' }>,
  source: Extract<
    Extract<FolderIndicatorDef, { kind: 'pointer' }>['source'],
    { kind: 'registry_rows' }
  >,
  ctx: FolderIndicatorEvalContext,
): FolderIndicatorValue | null {
  const rows = (ctx.registryRows.get(source.registryId) ?? []).filter((row) =>
    def.where.length === 0 ? true : matchesAll(toRegistryPredicateRow(row), def.where, ctx),
  );
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => {
    switch (source.order) {
      case 'newest':
        return b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);
      case 'oldest':
        return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      case 'latest_updated':
        return b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id);
    }
  });
  const winner = sorted[0]!;
  const v: string | number | boolean | CustomFieldValue | null =
    source.extract.kind === 'row_number'
      ? winner.number
      : extractFieldValue(
          winner.customFields[source.extract.fieldId],
          ctx.defs.get(source.extract.fieldId),
        );
  return {
    kind: 'pointer_registry',
    v,
    registryId: source.registryId,
    rowId: winner.id,
    rowNumber: winner.number,
  };
}

function evalSummary(
  def: Extract<FolderIndicatorDef, { kind: 'summary' }>,
  ctx: FolderIndicatorEvalContext,
): FolderIndicatorValue {
  const filteredTasks =
    def.source.kind === 'folder_tasks'
      ? filterOpenTasks(ctx.tasks, def.source.typeIds, def.where, ctx)
      : [];
  const rows: FolderPredicateRow[] =
    def.source.kind === 'folder_tasks'
      ? filteredTasks.map(toTaskPredicateRow)
      : (ctx.registryRows.get(def.source.registryId) ?? [])
          .map(toRegistryPredicateRow)
          .filter((row) => (def.where.length === 0 ? true : matchesAll(row, def.where, ctx)));

  const { aggregate } = def;
  switch (aggregate.fn) {
    case 'count':
      return { kind: 'summary_number', v: rows.length, total: rows.length };
    case 'any':
      return { kind: 'summary_bool', v: rows.length > 0, total: rows.length };
    case 'ratio': {
      const matched = rows.filter((row) => matchesAll(row, aggregate.match, ctx)).length;
      return { kind: 'summary_ratio', v: matched, matched, total: rows.length };
    }
    case 'all': {
      if (rows.length === 0) return { kind: 'summary_bool', v: null, total: 0 };
      const passed = rows.every((row) => matchesAll(row, aggregate.match, ctx));
      return { kind: 'summary_bool', v: passed, total: rows.length };
    }
    case 'sum':
    case 'min':
    case 'max':
      if (
        def.source.kind === 'folder_tasks' &&
        (aggregate.field === 'spentMinutes' || aggregate.field === 'plannedMinutes')
      ) {
        return evalSystemNumericAggregate(aggregate.fn, aggregate.field, filteredTasks);
      }
      return evalFieldAggregate(aggregate.fn, aggregate.field, rows, ctx.defs);
  }
}
