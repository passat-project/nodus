import { useMemo } from 'react';
import {
  customFieldIdOfKey,
  indicatorFieldKey,
  matchesWithLayout,
  ui,
  type CustomFieldDefinition,
  type FolderIndicatorDef,
  type FolderIndicatorValue,
  type FolderListItem,
  type NodeKind,
} from '@nodus/contracts';

import { useNodeKinds } from '../api/node-kinds.js';
import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import type { FilterFieldDef } from './list-filters.js';

/** Тип значения показателя для панели фильтров и SQL-перевода (#865). */
export type IndicatorFilterKind = 'numeric' | 'money' | 'boolean' | 'text';

/** Определить вид значения показателя по его схеме и реестру атрибутов. */
export function indicatorFilterKind(
  ind: FolderIndicatorDef,
  cfDefs: readonly CustomFieldDefinition[],
): IndicatorFilterKind {
  if (ind.kind === 'pointer') {
    const ext = ind.source.extract;
    if (ext.kind === 'field') {
      const cf = cfDefs.find((d) => d.id === ext.fieldId);
      return cfTypeToKind(cf?.type);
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
      const id = customFieldIdOfKey(ind.aggregate.field);
      const cf = id ? cfDefs.find((d) => d.id === id) : undefined;
      return cfTypeToKind(cf?.type);
    }
  }
}

/** Идентификатор валюты денежного показателя (если у исходного атрибута задана валюта). */
export function indicatorMoneyCurrencyId(
  ind: FolderIndicatorDef,
  cfDefs: readonly CustomFieldDefinition[],
): string | undefined {
  const cfId =
    ind.kind === 'pointer'
      ? ind.source.extract.kind === 'field'
        ? ind.source.extract.fieldId
        : null
      : ind.aggregate.fn === 'sum' || ind.aggregate.fn === 'min' || ind.aggregate.fn === 'max'
        ? customFieldIdOfKey(ind.aggregate.field)
        : null;
  if (!cfId) return undefined;
  return cfDefs.find((d) => d.id === cfId)?.settings.currencyId ?? undefined;
}

function cfTypeToKind(type: CustomFieldDefinition['type'] | undefined): IndicatorFilterKind {
  switch (type) {
    case 'number':
    case 'duration':
      return 'numeric';
    case 'money':
      return 'money';
    case 'bool':
      return 'boolean';
    default:
      return 'text';
  }
}

function numericFromIndicator(val: FolderIndicatorValue | null | undefined): number | undefined {
  if (!val) return undefined;
  if (val.kind === 'summary_number') return val.v ?? undefined;
  if (val.kind === 'summary_ratio') return val.v ?? undefined;
  if (typeof val.v === 'number') return val.v;
  if (val.v && typeof val.v === 'object' && 'amount' in val.v) {
    const amount = (val.v as { amount?: unknown }).amount;
    return typeof amount === 'number' ? amount : undefined;
  }
  return undefined;
}

function textFromIndicator(val: FolderIndicatorValue | null | undefined): string {
  if (!val) return '';
  if (val.kind === 'pointer_task') {
    return [val.stageName, val.taskTitle, `#${val.taskNumber}`, val.v ?? '']
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }
  return String(val.v ?? '').toLowerCase();
}

/** Построить описания полей панели фильтра по показателям типов папок (#865). */
export function makeFolderIndicatorFilterDefs(
  kinds: readonly Pick<NodeKind, 'id' | 'indicators'>[],
  cfDefs: readonly CustomFieldDefinition[],
): FilterFieldDef<FolderListItem>[] {
  const result: FilterFieldDef<FolderListItem>[] = [];
  const seen = new Set<string>();

  for (const kind of kinds) {
    for (const ind of kind.indicators ?? []) {
      if (seen.has(ind.id)) continue;
      seen.add(ind.id);
      const valueKind = indicatorFilterKind(ind, cfDefs);
      const base = {
        id: indicatorFieldKey(ind.id),
        label: ind.name,
        group: ui.filters.groupIndicators,
      };

      if (valueKind === 'numeric' || valueKind === 'money') {
        result.push({
          ...base,
          type: 'numberRange',
          match: (folder, raw) => {
            const range = raw as { from?: number; to?: number } | undefined;
            if (!range || (range.from === undefined && range.to === undefined)) return true;
            const num = numericFromIndicator(folder.indicatorValues?.[ind.id]);
            if (num === undefined) return false;
            if (range.from !== undefined && num < range.from) return false;
            if (range.to !== undefined && num > range.to) return false;
            return true;
          },
        });
      } else if (valueKind === 'boolean') {
        result.push({
          ...base,
          type: 'select',
          booleanValue: true,
          options: [
            { value: 'true', label: ui.nodeKinds.indicators.yes },
            { value: 'false', label: ui.nodeKinds.indicators.no },
          ],
          match: (folder, raw) => {
            if (typeof raw !== 'string' || !raw) return true;
            const v = folder.indicatorValues?.[ind.id]?.v;
            if (typeof v !== 'boolean') return false;
            return raw === 'true' ? v : !v;
          },
        });
      } else {
        result.push({
          ...base,
          type: 'text',
          match: (folder, raw) => {
            const q = typeof raw === 'string' ? raw.trim() : '';
            if (!q) return true;
            return matchesWithLayout(textFromIndicator(folder.indicatorValues?.[ind.id]), q);
          },
        });
      }
    }
  }
  return result;
}

/** Хук описаний фильтров по показателям всех живых типов папок (#865). */
export function useFolderIndicatorFilterDefs(): FilterFieldDef<FolderListItem>[] {
  const { data: kinds } = useNodeKinds();
  const { data: taskDefs } = useCustomFieldDefinitions('task');
  const { data: regDefs } = useCustomFieldDefinitions('registry');
  const cfDefs = useMemo(() => [...(taskDefs ?? []), ...(regDefs ?? [])], [taskDefs, regDefs]);
  return useMemo(() => makeFolderIndicatorFilterDefs(kinds ?? [], cfDefs), [kinds, cfDefs]);
}
