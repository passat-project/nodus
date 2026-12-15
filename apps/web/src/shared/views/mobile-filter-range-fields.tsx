import {
  filtersStrings,
  ui,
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
import type { ReactNode } from 'react';

import { DateTimePicker } from '../ui/date-time-picker.js';
import { dateToDay, dayToDate } from './filter-field-operators.js';
import {
  isFilterConditionValue,
  type DateRangeValue,
  type FilterFieldDef,
  type FilterValue,
} from './list-filters.js';
import { MobileEnhancedScalarField, MobileOpSelect } from './mobile-filter-scalar-field.js';

export { MobileEnhancedScalarField, MobileOpSelect };

/** Мобильный контрол даты с операторами (`between`, `date_relative`, `eq`, `gt`, `lt`, `empty`, `not_empty`). */
export function MobileEnhancedDateField<T>({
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
  const cond = isFilterConditionValue(value) ? value : null;
  const op =
    cond && ['between', 'date_relative', 'eq', 'gt', 'lt', 'empty', 'not_empty'].includes(cond.op)
      ? cond.op
      : 'between';
  const range: DateRangeValue =
    cond && cond.op === 'between' && typeof cond.value === 'object' && cond.value !== null
      ? (cond.value as DateRangeValue)
      : !cond && typeof value === 'object' && value !== null
        ? (value as DateRangeValue)
        : {};
  const singleDay = cond && typeof cond.value === 'string' ? cond.value : undefined;
  const relVal: RelativeDateValue =
    cond &&
    cond.op === 'date_relative' &&
    typeof cond.value === 'object' &&
    cond.value !== null &&
    'preset' in cond.value
      ? (cond.value as RelativeDateValue)
      : { preset: 'this_week' };
  const needsDays = relVal.preset === 'last_n_days' || relVal.preset === 'next_n_days';

  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
          {def.label}
        </span>
        <MobileOpSelect
          value={op}
          options={['between', 'date_relative', 'eq', 'gt', 'lt', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else if (nextOp === 'date_relative')
              onChange({ __cond: true, op: 'date_relative', value: { preset: 'this_week' } });
            else if (nextOp === 'between') onChange(undefined);
            else onChange({ __cond: true, op: nextOp, value: singleDay });
          }}
        />
        {hideBtn}
      </div>

      {op === 'empty' || op === 'not_empty' ? null : op === 'date_relative' ? (
        <div className="flex items-center gap-2">
          <Select
            value={relVal.preset}
            onValueChange={(p) => {
              const preset = p as RelativeDatePreset;
              const withDays = preset === 'last_n_days' || preset === 'next_n_days';
              onChange({
                __cond: true,
                op: 'date_relative',
                value: withDays ? { preset, days: relVal.days ?? 14 } : { preset },
              });
            }}
          >
            <SelectTrigger className="h-11 flex-1 rounded-xl text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" side="bottom" align="start">
              {(Object.keys(filtersStrings.relativeDates) as RelativeDatePreset[]).map((p) => (
                <SelectItem key={p} value={p}>
                  {filtersStrings.relativeDates[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {needsDays ? (
            <Input
              type="number"
              min={1}
              max={365}
              value={relVal.days ?? 14}
              onChange={(e) =>
                onChange({
                  __cond: true,
                  op: 'date_relative',
                  value: {
                    preset: relVal.preset,
                    days: Math.max(1, Math.min(365, Number(e.target.value) || 1)),
                  },
                })
              }
              className="h-11 w-20 rounded-xl text-sm tabular-nums"
            />
          ) : null}
        </div>
      ) : op === 'between' ? (
        <div className="grid grid-cols-2 gap-2">
          <DateTimePicker
            withTime={false}
            format="full"
            ariaLabel={`${def.label}: ${ui.filters.dateFrom}`}
            placeholder={ui.filters.dateFrom}
            clearLabel={ui.filters.reset}
            value={dayToDate(range.from)}
            onChange={(date) => {
              const next = { ...range, from: dateToDay(date) };
              onChange(
                !next.from && !next.to ? undefined : { __cond: true, op: 'between', value: next },
              );
            }}
          />
          <DateTimePicker
            withTime={false}
            format="full"
            ariaLabel={`${def.label}: ${ui.filters.dateTo}`}
            placeholder={ui.filters.dateTo}
            clearLabel={ui.filters.reset}
            value={dayToDate(range.to)}
            onChange={(date) => {
              const next = { ...range, to: dateToDay(date) };
              onChange(
                !next.from && !next.to ? undefined : { __cond: true, op: 'between', value: next },
              );
            }}
          />
        </div>
      ) : (
        <DateTimePicker
          withTime={false}
          format="full"
          ariaLabel={def.label}
          placeholder={filtersStrings.panel.exactDate}
          clearLabel={ui.filters.reset}
          value={dayToDate(singleDay)}
          onChange={(date) => {
            const day = dateToDay(date);
            onChange(day ? { __cond: true, op, value: day } : undefined);
          }}
        />
      )}
    </div>
  );
}
