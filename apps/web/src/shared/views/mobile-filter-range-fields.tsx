import {
  filtersStrings,
  ui,
  type FilterOp,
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
  type NumberRangeValue,
} from './list-filters.js';

/** Компактный мобильный выбор оператора условия (`text-sm`, `position="popper"`). */
export function MobileOpSelect({
  value,
  options,
  onChange,
}: {
  value: FilterOp;
  options: readonly FilterOp[];
  onChange: (next: FilterOp) => void;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as FilterOp)}>
      <SelectTrigger className="h-9 w-auto min-w-[7.5rem] shrink-0 rounded-lg px-2.5 text-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" side="bottom" align="start">
        {options.map((op) => (
          <SelectItem key={op} value={op}>
            {filtersStrings.shortOperators[op]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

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

/** Мобильный контрол чисел / текста с операторами для режима `workspace`. */
export function MobileEnhancedScalarField<T>({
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
  if (def.type === 'numberRange') {
    const cond = isFilterConditionValue(value) ? value : null;
    const op =
      cond && ['between', 'eq', 'gt', 'lt', 'empty', 'not_empty'].includes(cond.op)
        ? cond.op
        : 'between';
    const range: NumberRangeValue =
      cond && cond.op === 'between' && typeof cond.value === 'object' && cond.value !== null
        ? (cond.value as NumberRangeValue)
        : !cond && typeof value === 'object' && value !== null
          ? (value as NumberRangeValue)
          : {};
    const numVal = cond && typeof cond.value === 'number' ? String(cond.value) : '';
    return (
      <div className="flex flex-col gap-1.5 py-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
            {def.label}
          </span>
          <MobileOpSelect
            value={op}
            options={['between', 'eq', 'gt', 'lt', 'empty', 'not_empty']}
            onChange={(nextOp) => {
              if (nextOp === 'empty' || nextOp === 'not_empty')
                onChange({ __cond: true, op: nextOp });
              else if (nextOp === 'between') onChange(undefined);
              else
                onChange({ __cond: true, op: nextOp, value: numVal ? Number(numVal) : undefined });
            }}
          />
          {hideBtn}
        </div>
        {op === 'empty' || op === 'not_empty' ? null : op === 'between' ? (
          <div className="grid grid-cols-2 gap-2">
            <Input
              type="number"
              value={range.from ?? ''}
              placeholder={ui.filters.numberFrom}
              aria-label={`${def.label}: ${ui.filters.numberFrom}`}
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value);
                onChange(
                  n === undefined && range.to === undefined
                    ? undefined
                    : { __cond: true, op: 'between', value: { ...range, from: n } },
                );
              }}
              className="h-11 rounded-xl text-sm tabular-nums"
            />
            <Input
              type="number"
              value={range.to ?? ''}
              placeholder={ui.filters.numberTo}
              aria-label={`${def.label}: ${ui.filters.numberTo}`}
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value);
                onChange(
                  range.from === undefined && n === undefined
                    ? undefined
                    : { __cond: true, op: 'between', value: { ...range, to: n } },
                );
              }}
              className="h-11 rounded-xl text-sm tabular-nums"
            />
          </div>
        ) : (
          <Input
            type="number"
            value={numVal}
            placeholder={filtersStrings.advanced.enterValue}
            aria-label={def.label}
            onChange={(e) => {
              const n = e.target.value === '' ? undefined : Number(e.target.value);
              onChange(n === undefined ? undefined : { __cond: true, op, value: n });
            }}
            className="h-11 rounded-xl text-sm tabular-nums"
          />
        )}
      </div>
    );
  }

  const textCond = isFilterConditionValue(value) ? value : null;
  const textOp =
    textCond && ['contains', 'eq', 'empty', 'not_empty'].includes(textCond.op)
      ? textCond.op
      : 'contains';
  const textStr = textCond
    ? typeof textCond.value === 'string'
      ? textCond.value
      : ''
    : typeof value === 'string'
      ? value
      : '';

  return (
    <div className="flex flex-col gap-1.5 py-1.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
          {def.label}
        </span>
        <MobileOpSelect
          value={textOp}
          options={['contains', 'eq', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else onChange(textStr ? { __cond: true, op: nextOp, value: textStr } : undefined);
          }}
        />
        {hideBtn}
      </div>
      {textOp === 'empty' || textOp === 'not_empty' ? null : (
        <Input
          value={textStr}
          aria-label={def.label}
          onChange={(e) => {
            const v = e.target.value;
            onChange(!v ? undefined : { __cond: true, op: textOp, value: v });
          }}
          placeholder={def.placeholder ?? ui.filters.any}
          className="h-11 w-full rounded-xl text-sm"
        />
      )}
    </div>
  );
}
