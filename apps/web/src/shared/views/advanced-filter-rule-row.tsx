import { Trash2 } from 'lucide-react';
import {
  filtersStrings,
  isActorToken,
  type ActorToken,
  type BetweenValue,
  type FilterOp,
  type FilterRule,
  type RelativeDatePreset,
  type RelativeDateValue,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { DateTimePicker } from '../ui/date-time-picker.js';
import { SubjectPicker } from '../ui/subject-picker/subject-picker-popover.js';
import { EntityRefFilterPicker } from './entity-ref-filter-picker.js';
import { FilterCombobox } from './filter-combobox.js';
import { dateToDay, dayToDate } from './filter-field-operators.js';
import type { FilterFieldDef } from './list-filters.js';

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
  fieldKeyMap,
  reverseKeyMap,
  onChange,
  onRemove,
}: {
  rule: FilterRule;
  defs: readonly FilterFieldDef<T>[];
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  onChange: (next: FilterRule) => void;
  onRemove: () => void;
}) {
  const s = filtersStrings;
  const selectableDefs = defs.filter((d) => !d.hidden && d.type !== 'toggle');
  const uiFieldId = reverseKeyMap?.[rule.field] ?? rule.field;
  const currentDef = selectableDefs.find((d) => d.id === uiFieldId) ?? selectableDefs[0];
  const ops = currentDef ? operatorsForFieldType(currentDef.type) : (['eq', 'ne'] as const);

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

function RuleValueEditor<T>({
  rule,
  def,
  onChange,
}: {
  rule: FilterRule;
  def?: FilterFieldDef<T>;
  onChange: (next: FilterRule) => void;
}) {
  const s = filtersStrings;
  if (rule.op === 'empty' || rule.op === 'not_empty') {
    return <span className="px-2 text-sm text-muted-foreground">{s.operators[rule.op]}</span>;
  }

  if (rule.op === 'date_relative') {
    const val: RelativeDateValue =
      typeof rule.value === 'object' && rule.value !== null && 'preset' in rule.value
        ? (rule.value as RelativeDateValue)
        : { preset: 'today' };
    const needsDays = val.preset === 'last_n_days' || val.preset === 'next_n_days';
    return (
      <div className="flex items-center gap-1.5">
        <Select
          value={val.preset}
          onValueChange={(p) => {
            const preset = p as RelativeDatePreset;
            const withDays = preset === 'last_n_days' || preset === 'next_n_days';
            onChange({
              ...rule,
              value: withDays ? { preset, days: val.days ?? 14 } : { preset },
            });
          }}
        >
          <SelectTrigger className="h-8 flex-1 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" side="bottom" align="start">
            {(Object.keys(s.relativeDates) as RelativeDatePreset[]).map((p) => (
              <SelectItem key={p} value={p}>
                {s.relativeDates[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {needsDays ? (
          <Input
            type="number"
            min={1}
            max={365}
            value={val.days ?? 14}
            onChange={(e) =>
              onChange({
                ...rule,
                value: {
                  preset: val.preset,
                  days: Math.max(1, Math.min(365, Number(e.target.value) || 1)),
                },
              })
            }
            className="h-8 w-20 text-sm tabular-nums"
          />
        ) : null}
      </div>
    );
  }

  if (def?.type === 'person') {
    const arr = Array.isArray(rule.value)
      ? (rule.value as readonly unknown[]).filter(isActorToken)
      : isActorToken(rule.value)
        ? [rule.value]
        : [];
    return (
      <SubjectPicker
        tokens={arr as ActorToken[]}
        ariaLabel={def.label}
        onChange={(nextTokens) => onChange({ ...rule, value: nextTokens })}
      />
    );
  }

  if (def?.type === 'entityRef' && def.refKind) {
    const ids = Array.isArray(rule.value)
      ? rule.value.filter((x): x is string => typeof x === 'string')
      : typeof rule.value === 'string'
        ? [rule.value]
        : [];
    return (
      <EntityRefFilterPicker
        refKind={def.refKind}
        registryId={def.refRegistryId}
        selectedIds={ids}
        ariaLabel={def.label}
        onChange={(nextIds) => onChange({ ...rule, value: nextIds })}
      />
    );
  }

  if (def?.type === 'select') {
    const strVal =
      typeof rule.value === 'boolean'
        ? String(rule.value)
        : typeof rule.value === 'string'
          ? rule.value
          : undefined;
    return (
      <FilterCombobox
        options={def.options ?? []}
        value={strVal}
        onChange={(v) =>
          onChange({
            ...rule,
            value: def.booleanValue ? (v === 'true' ? true : v === 'false' ? false : undefined) : v,
          })
        }
        ariaLabel={def.label}
      />
    );
  }

  if (def?.type === 'dateRange') {
    if (rule.op === 'between') {
      const b = (rule.value ?? {}) as BetweenValue;
      return (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={s.panel.fromPlaceholder}
              placeholder={s.panel.fromPlaceholder}
              value={dayToDate(typeof b.from === 'string' ? b.from : undefined)}
              onChange={(d) => onChange({ ...rule, value: { ...b, from: dateToDay(d) } })}
            />
          </div>
          <div className="min-w-0 flex-1">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={s.panel.toPlaceholder}
              placeholder={s.panel.toPlaceholder}
              value={dayToDate(typeof b.to === 'string' ? b.to : undefined)}
              onChange={(d) => onChange({ ...rule, value: { ...b, to: dateToDay(d) } })}
            />
          </div>
        </div>
      );
    }
    return (
      <DateTimePicker
        withTime={false}
        format="full"
        ariaLabel={def.label}
        placeholder={s.panel.exactDate}
        value={dayToDate(typeof rule.value === 'string' ? rule.value : undefined)}
        onChange={(d) => onChange({ ...rule, value: dateToDay(d) })}
      />
    );
  }

  if (def?.type === 'numberRange') {
    if (rule.op === 'between') {
      const b = (rule.value ?? {}) as BetweenValue;
      return (
        <div className="flex items-center gap-1">
          <Input
            type="number"
            value={typeof b.from === 'number' ? b.from : ''}
            onChange={(e) =>
              onChange({
                ...rule,
                value: { ...b, from: e.target.value === '' ? undefined : Number(e.target.value) },
              })
            }
            placeholder={s.panel.fromPlaceholder}
            className="h-8 flex-1 text-sm"
          />
          <Input
            type="number"
            value={typeof b.to === 'number' ? b.to : ''}
            onChange={(e) =>
              onChange({
                ...rule,
                value: { ...b, to: e.target.value === '' ? undefined : Number(e.target.value) },
              })
            }
            placeholder={s.panel.toPlaceholder}
            className="h-8 flex-1 text-sm"
          />
        </div>
      );
    }
    return (
      <Input
        type="number"
        value={typeof rule.value === 'number' ? rule.value : ''}
        onChange={(e) =>
          onChange({
            ...rule,
            value: e.target.value === '' ? undefined : Number(e.target.value),
          })
        }
        placeholder={s.advanced.enterValue}
        className="h-8 text-sm"
      />
    );
  }

  return (
    <Input
      value={typeof rule.value === 'string' ? rule.value : ''}
      onChange={(e) => onChange({ ...rule, value: e.target.value || undefined })}
      placeholder={s.advanced.enterValue}
      className="h-8 text-sm"
    />
  );
}
