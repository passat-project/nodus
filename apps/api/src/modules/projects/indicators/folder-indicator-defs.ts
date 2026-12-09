import {
  customFieldIdOfKey,
  type CustomFieldDefinition,
  type FolderIndicatorDef,
  type FolderIndicatorValue,
  type NodeKind,
} from '@nodus/contracts';

import type {
  ListIndicatorDef,
  ListIndicatorValueKind,
} from '../../../core/lists/list-indicator-sql.js';

/**
 * Построить карту SQL-описаний показателей `indicatorId → ListIndicatorDef`
 * для списка папок и CSV-выгрузки (#865). Скрытые для пользователя показатели
 * (ограниченный реестр без прав просмотра) в карту НЕ попадают, чтобы SQL
 * трактовал их как отсутствующие (защита от утечки через фильтры/сортировку).
 */
export function buildFolderIndicatorSqlDefs(
  kinds: readonly NodeKind[],
  cfDefs: ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type'>>,
  hiddenIds: ReadonlySet<string> = new Set(),
): Map<string, ListIndicatorDef> {
  const map = new Map<string, ListIndicatorDef>();
  for (const kind of kinds) {
    for (const ind of kind.indicators ?? []) {
      if (hiddenIds.has(ind.id)) continue;
      map.set(ind.id, {
        id: ind.id,
        valueKind: valueKindOf(ind, cfDefs),
      });
    }
  }
  return map;
}

function valueKindOf(
  ind: FolderIndicatorDef,
  cfDefs: ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type'>>,
): ListIndicatorValueKind {
  if (ind.kind === 'pointer') {
    const extract = ind.source.extract;
    if (extract.kind === 'deadline') return 'datetime';
    if (extract.kind === 'field') {
      const cf = cfDefs.get(extract.fieldId);
      return cfTypeToValueKind(cf?.type);
    }
    return 'text';
  }
  switch (ind.aggregate.fn) {
    case 'count':
    case 'ratio':
      return 'numeric';
    case 'all':
    case 'any':
      return 'boolean';
    case 'sum':
    case 'min':
    case 'max': {
      if (ind.aggregate.field === 'spentMinutes' || ind.aggregate.field === 'plannedMinutes') {
        return 'numeric';
      }
      const cfId = customFieldIdOfKey(ind.aggregate.field);
      const cf = cfId ? cfDefs.get(cfId) : undefined;
      return cfTypeToValueKind(cf?.type);
    }
  }
}

function cfTypeToValueKind(
  type: CustomFieldDefinition['type'] | undefined,
): ListIndicatorValueKind {
  switch (type) {
    case 'number':
    case 'duration':
      return 'numeric';
    case 'money':
      return 'money';
    case 'bool':
      return 'boolean';
    case 'datetime':
      return 'datetime';
    default:
      return 'text';
  }
}

/** Текстовое представление показателя для CSV-выгрузки (#865). */
export function formatIndicatorForCsv(
  value: FolderIndicatorValue | null | undefined,
  boolLabels: { true: string; false: string },
): string | number | null {
  if (!value) return null;
  switch (value.kind) {
    case 'pointer_task':
      if (
        value.v !== null &&
        value.v !== value.stageId &&
        value.v !== value.taskTitle &&
        value.v !== value.assigneeId
      ) {
        return typeof value.v === 'number' ? value.v : String(value.v);
      }
      if (value.stageName) return `${value.stageName} (#${value.taskNumber} ${value.taskTitle})`;
      return `#${value.taskNumber} ${value.taskTitle}`;
    case 'pointer_registry':
      return value.v === null ? null : typeof value.v === 'number' ? value.v : String(value.v);
    case 'summary_number':
      return value.v;
    case 'summary_ratio':
      return `${value.matched} из ${value.total}`;
    case 'summary_bool':
      return value.v === null ? null : value.v ? boolLabels.true : boolLabels.false;
    case 'summary_value':
      if (value.v === null) return null;
      if (typeof value.v === 'number') return value.v;
      if (typeof value.v === 'boolean') return value.v ? boolLabels.true : boolLabels.false;
      if (typeof value.v === 'object' && 'amount' in value.v) {
        return Number((value.v as { amount: number }).amount);
      }
      return String(value.v);
  }
}
