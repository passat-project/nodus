import { useState, type ReactNode } from 'react';
import { filtersStrings, ui, type FilterOp } from '@nodus/contracts';

import { CompactOpSelect } from './filter-field-operators.js';
import { FilterMultiSelect } from './filter-multi-select.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterOption,
  type FilterValue,
} from './list-filters.js';

/** Извлекает список выбранных строковых значений из простого или расширенного значения фильтра `select`. */
export function extractSelectValues(value: FilterValue): string[] {
  if (isFilterConditionValue(value)) {
    if (Array.isArray(value.value)) {
      return value.value.filter((item): item is string => typeof item === 'string');
    }
    if (typeof value.value === 'string' && value.value.length > 0) {
      return [value.value];
    }
    return [];
  }
  if (typeof value === 'string' && value.length > 0) return [value];
  return [];
}

/** Преобразует оператор включения/исключения и список значений в каноничный `FilterValue`. */
export function buildSelectFilterValue(
  op: 'in' | 'not_in',
  values: readonly string[],
): FilterValue {
  if (values.length === 0) return undefined;
  if (values.length === 1) {
    return op === 'in' ? values[0] : { __cond: true, op: 'ne', value: values[0] };
  }
  return { __cond: true, op, value: [...values] };
}

/** Определяет активный оператор (`in` / `not_in` / `empty` / `not_empty`) для спискового поля. */
export function resolveMultiSelectOp(
  value: FilterValue,
  draftOp: FilterOp | null,
): 'in' | 'not_in' | 'empty' | 'not_empty' {
  const cond = isFilterConditionValue(value) ? value : null;
  if (isActiveFilter(value)) {
    if (cond?.op === 'empty' || cond?.op === 'not_empty') return cond.op;
    if (cond?.op === 'ne' || cond?.op === 'not_in') return 'not_in';
    return 'in';
  }
  return draftOp === 'not_in' ? 'not_in' : 'in';
}

/** Формирует компактную сводку выбранных опций для мобильного триггера спискового фильтра. */
export function formatMultiSelectSummary(
  options: readonly FilterOption[],
  values: readonly string[],
  placeholder?: string,
): string {
  if (values.length === 0) return placeholder ?? ui.filters.any;
  const byValue = new Map(options.map((o) => [o.value, o] as const));
  const labels = values.map((v) => byValue.get(v)?.shortLabel ?? byValue.get(v)?.label ?? v);
  if (labels.length <= 2) return labels.join(', ');
  return `${labels[0]} +${labels.length - 1}`;
}

/**
 * Расширенный списковый контрол быстрой панели (`type: 'select'`, не булевый и не `simpleOnly`, #1962):
 * поддерживает множественный выбор (`FilterMultiSelect`) и корректно отображает `op: 'in' | 'not_in'`,
 * сохранённые в том числе из окна «Расширенный фильтр».
 */
export function FilterSelectEnhancedControl<T>({
  def,
  value,
  onChange,
  hideBtn,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  hideBtn: ReactNode;
}) {
  // Черновик оператора удерживает выбор «Кроме» на пустом поле до выбора значений.
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const op = resolveMultiSelectOp(value, draftOp);
  const values = extractSelectValues(value);

  return (
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      <CompactOpSelect
        value={op}
        options={['in', 'not_in', 'empty', 'not_empty']}
        onChange={(nextOp) => {
          if (nextOp === 'empty' || nextOp === 'not_empty') {
            setDraftOp(null);
            onChange({ __cond: true, op: nextOp });
          } else {
            const multiOp = nextOp === 'not_in' ? 'not_in' : 'in';
            setDraftOp(multiOp);
            onChange(buildSelectFilterValue(multiOp, values));
          }
        }}
      />
      {op === 'empty' || op === 'not_empty' ? (
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {filtersStrings.operators[op]}
        </span>
      ) : (
        <div className="min-w-0 flex-1">
          <FilterMultiSelect
            options={def.options ?? []}
            values={values}
            onChange={(nextValues) => onChange(buildSelectFilterValue(op, nextValues))}
            ariaLabel={def.label}
            placeholder={def.placeholder ?? ui.filters.any}
          />
        </div>
      )}
      {hideBtn}
    </div>
  );
}
