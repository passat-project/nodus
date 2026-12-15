import { Trash2 } from 'lucide-react';
import {
  filtersStrings,
  type FilterOp,
  type FilterRule,
  type ListGroup,
  type ListSort,
  type ListTotal,
  type ListViewColumn,
  type UpdateSavedViewBody,
  type FilterGroup,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { RuleValueEditor } from './advanced-filter-rule-value.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

export interface ExtSnap {
  sort: ListSort[];
  group?: ListGroup;
  totals: ListTotal[];
  columns: ListViewColumn[];
}

export type WorkspaceExtras = FilterWorkspaceState & {
  canCreateCompanyFilter?: boolean;
  excludeFromServerTree?: ReadonlySet<string>;
  extSnapshot?: ExtSnap | (() => ExtSnap);
  getExtSnapshot?: () => ExtSnap;
  snapshotColumns?: () => string[];
};

/** Собирает patch для `updateFilter` с учётом колонок/сортировки/группировки/итогов. */
export function buildUpdateViewPatch(params: {
  wsExt: WorkspaceExtras;
  name: string;
  tree: FilterGroup;
  includeColumns: boolean;
  forAll: boolean;
  canCreateCompany: boolean;
}): UpdateSavedViewBody {
  const { wsExt, name, tree, includeColumns, forAll, canCreateCompany } = params;
  const extSnap =
    typeof wsExt.extSnapshot === 'function'
      ? wsExt.extSnapshot()
      : (wsExt.extSnapshot ?? wsExt.getExtSnapshot?.());
  const snappedColumns =
    includeColumns && typeof wsExt.snapshotColumns === 'function'
      ? wsExt.snapshotColumns().map((field) => ({ field: field as ListViewColumn['field'] }))
      : extSnap?.columns;
  return {
    name,
    filterTree: tree,
    includeColumns,
    ...(canCreateCompany ? { level: forAll ? 'company' : 'personal' } : {}),
    ...(extSnap
      ? { sort: extSnap.sort, group: extSnap.group ?? null, totals: extSnap.totals }
      : {}),
    ...(snappedColumns ? { columns: snappedColumns } : {}),
  };
}

/** Допустимые операторы в расширенном конструкторе по типу поля. */
export function operatorsForFieldType(type: FilterFieldDef<unknown>['type']): readonly FilterOp[] {
  switch (type) {
    case 'person':
      return ['in', 'not_in', 'empty', 'not_empty'];
    case 'entityRef':
      return ['in', 'not_in', 'empty', 'not_empty'];
    case 'select':
      return ['eq', 'ne', 'empty', 'not_empty'];
    case 'dateRange':
      return [
        'eq',
        'ne',
        'lt',
        'lte',
        'gt',
        'gte',
        'between',
        'date_relative',
        'empty',
        'not_empty',
      ];
    case 'numberRange':
      return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty'];
    default:
      return ['contains', 'not_contains', 'eq', 'ne', 'empty', 'not_empty'];
  }
}

/**
 * Одна строка условия `Поле · Оператор · Значение` в большом окне «Расширенный фильтр» (#1319).
 */
export function AdvancedFilterRuleRow<T>({
  rule,
  defs,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  onChange,
  onRemove,
}: {
  rule: FilterRule;
  defs: readonly FilterFieldDef<T>[];
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  onChange: (next: FilterRule) => void;
  onRemove: () => void;
}) {
  const s = filtersStrings;
  const selectableDefs = defs.filter(
    (d) =>
      !d.hidden &&
      d.type !== 'toggle' &&
      d.id !== CLOSED_SLICE_FIELD_ID &&
      !excludeFieldIds?.has(d.id),
  );
  const uiFieldId = reverseKeyMap?.[rule.field] ?? rule.field;
  const currentDef = selectableDefs.find((d) => d.id === uiFieldId) ?? selectableDefs[0];
  const ops = currentDef ? operatorsForFieldType(currentDef.type) : (['eq', 'ne'] as const);

  /** Обрабатывает смену поля правила и сбрасывает оператор/значение к начальному. */
  const handleFieldChange = (nextUiId: string) => {
    const nextDef = selectableDefs.find((d) => d.id === nextUiId);
    const serverKey = fieldKeyMap?.[nextUiId] ?? nextUiId;
    const nextOps = nextDef ? operatorsForFieldType(nextDef.type) : (['eq'] as const);
    const nextOp = nextOps[0] ?? 'eq';
    onChange({
      kind: 'rule',
      field: serverKey,
      op: nextOp,
      ...(nextOp === 'date_relative' ? { value: { preset: 'today' } } : {}),
    });
  };

  /** Обрабатывает смену оператора правила и подбирает совместимое значение по умолчанию. */
  const handleOpChange = (nextOp: FilterOp) => {
    if (nextOp === 'empty' || nextOp === 'not_empty') {
      onChange({ kind: 'rule', field: rule.field, op: nextOp });
    } else if (nextOp === 'date_relative') {
      onChange({
        kind: 'rule',
        field: rule.field,
        op: nextOp,
        value: { preset: 'last_n_days', days: 14 },
      });
    } else if (nextOp === 'between') {
      onChange({ kind: 'rule', field: rule.field, op: nextOp, value: {} });
    } else {
      onChange({ kind: 'rule', field: rule.field, op: nextOp });
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Select value={currentDef?.id ?? uiFieldId} onValueChange={handleFieldChange}>
        <SelectTrigger className="h-8 w-44 shrink-0 text-sm">
          <SelectValue placeholder={s.advanced.pickField} />
        </SelectTrigger>
        <SelectContent position="popper" side="bottom" align="start">
          {selectableDefs.map((d) => (
            <SelectItem key={d.id} value={d.id}>
              {d.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select value={rule.op} onValueChange={(v) => handleOpChange(v as FilterOp)}>
        <SelectTrigger className="h-8 w-40 shrink-0 text-sm">
          <SelectValue placeholder={s.advanced.pickOperator} />
        </SelectTrigger>
        <SelectContent position="popper" side="bottom" align="start">
          {ops.map((op) => (
            <SelectItem key={op} value={op}>
              {s.operators[op]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="min-w-0 flex-1">
        <RuleValueEditor rule={rule} def={currentDef} onChange={onChange} />
      </div>

      <button
        type="button"
        onClick={onRemove}
        aria-label={s.advanced.removeRule}
        className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-danger"
      >
        <Trash2 className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}
