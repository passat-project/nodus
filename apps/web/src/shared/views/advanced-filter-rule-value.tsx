import type { ReactNode } from 'react';
import {
  filtersStrings,
  isActorToken,
  type ActorToken,
  type BetweenValue,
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
import { FilterMultiSelect } from './filter-multi-select.js';
import { dateToDay, dayToDate } from './filter-field-operators.js';
import type { FilterFieldDef } from './list-filters.js';

/**
 * Редактор значения для одной строки условия в окне «Расширенный фильтр» (#1319):
 * подбирает контрол в зависимости от выбранного оператора и типа поля.
 */
export function RuleValueEditor<T>({
  rule,
  def,
  disabled = false,
  onChange,
}: {
  rule: FilterRule;
  def?: FilterFieldDef<T>;
  /** Блокировка интерактивности в режиме только чтения (#1749). */
  disabled?: boolean;
  onChange: (next: FilterRule) => void;
}) {
  const s = filtersStrings;
  const wrapDisabled = (node: ReactNode) =>
    disabled ? <div className="pointer-events-none opacity-60">{node}</div> : node;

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
          disabled={disabled}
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
            disabled={disabled}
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
    return wrapDisabled(
      <SubjectPicker
        tokens={arr as ActorToken[]}
        ariaLabel={def.label}
        onChange={(nextTokens) => onChange({ ...rule, value: nextTokens })}
      />,
    );
  }

  if (def?.type === 'entityRef' && def.refKind) {
    const ids = Array.isArray(rule.value)
      ? rule.value.filter((x): x is string => typeof x === 'string')
      : typeof rule.value === 'string'
        ? [rule.value]
        : [];
    return wrapDisabled(
      <EntityRefFilterPicker
        refKind={def.refKind}
        registryId={def.refRegistryId}
        selectedIds={ids}
        ariaLabel={def.label}
        onChange={(nextIds) => onChange({ ...rule, value: nextIds })}
      />,
    );
  }

  if (def?.type === 'select') {
    if ((rule.op === 'in' || rule.op === 'not_in') && !def.booleanValue) {
      const selectedValues = Array.isArray(rule.value)
        ? rule.value.filter((x): x is string => typeof x === 'string')
        : typeof rule.value === 'string' && rule.value.length > 0
          ? [rule.value]
          : [];
      return (
        <FilterMultiSelect
          options={def.options ?? []}
          values={selectedValues}
          disabled={disabled}
          onChange={(nextValues) => onChange({ ...rule, value: nextValues })}
          ariaLabel={def.label}
        />
      );
    }
    const strVal =
      typeof rule.value === 'boolean'
        ? String(rule.value)
        : typeof rule.value === 'string'
          ? rule.value
          : undefined;
    return wrapDisabled(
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
      />,
    );
  }

  if (def?.type === 'dateRange') {
    if (rule.op === 'between') {
      const b = (rule.value ?? {}) as BetweenValue;
      return wrapDisabled(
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
        </div>,
      );
    }
    return wrapDisabled(
      <DateTimePicker
        withTime={false}
        format="full"
        ariaLabel={def.label}
        placeholder={s.panel.exactDate}
        value={dayToDate(typeof rule.value === 'string' ? rule.value : undefined)}
        onChange={(d) => onChange({ ...rule, value: dateToDay(d) })}
      />,
    );
  }

  if (def?.type === 'numberRange') {
    if (rule.op === 'between') {
      const b = (rule.value ?? {}) as BetweenValue;
      return (
        <div className="flex items-center gap-1">
          <Input
            type="number"
            disabled={disabled}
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
            disabled={disabled}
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
        disabled={disabled}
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
      disabled={disabled}
      value={typeof rule.value === 'string' ? rule.value : ''}
      onChange={(e) => onChange({ ...rule, value: e.target.value || undefined })}
      placeholder={s.advanced.enterValue}
      className="h-8 text-sm"
    />
  );
}
