import { useState, type ReactNode } from 'react';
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

import { DateTimePicker } from '../ui/date-time-picker.js';
import {
  isFilterConditionValue,
  type DateRangeValue,
  type FilterFieldDef,
  type FilterValue,
} from './list-filters.js';

/** Компактный дропдаун простого оператора в строке быстрого поповера (#1319). */
export function CompactOpSelect({
  value,
  options,
  onChange,
}: {
  value: FilterOp;
  options: readonly FilterOp[];
  onChange: (op: FilterOp) => void;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as FilterOp)}>
      <SelectTrigger className="h-8 w-[7.75rem] shrink-0 px-2 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((op) => (
          <SelectItem key={op} value={op} className="text-xs">
            {filtersStrings.shortOperators[op]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type DateMode =
  | 'between'
  | 'eq'
  | 'today'
  | 'this_week'
  | 'this_month'
  | 'last_n_days'
  | 'next_n_days'
  | 'empty'
  | 'not_empty';

/** Расширенный контрол даты быстрого поповера с относительными периодами (#1319). */
export function EnhancedDateControl<T>({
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
  const derivedMode: DateMode = cond
    ? cond.op === 'date_relative'
      ? (((cond.value as RelativeDateValue | undefined)?.preset as DateMode) ?? 'today')
      : cond.op === 'eq' || cond.op === 'empty' || cond.op === 'not_empty'
        ? cond.op
        : 'between'
    : 'between';
  const [draftMode, setDraftMode] = useState<DateMode | null>(null);
  const mode: DateMode = cond || value !== undefined ? derivedMode : (draftMode ?? 'between');

  const relDays =
    cond?.op === 'date_relative' &&
    typeof (cond.value as RelativeDateValue | undefined)?.days === 'number'
      ? (cond.value as RelativeDateValue).days!
      : 14;

  const range: DateRangeValue =
    cond?.op === 'between' && typeof cond.value === 'object' && cond.value !== null
      ? (cond.value as DateRangeValue)
      : !cond && typeof value === 'object' && value !== null
        ? (value as DateRangeValue)
        : {};

  const exactDay = cond?.op === 'eq' && typeof cond.value === 'string' ? cond.value : undefined;
  const s = filtersStrings;

  const switchMode = (next: DateMode) => {
    setDraftMode(next);
    if (next === 'empty' || next === 'not_empty') {
      onChange({ __cond: true, op: next });
    } else if (next === 'today' || next === 'this_week' || next === 'this_month') {
      onChange({ __cond: true, op: 'date_relative', value: { preset: next } });
    } else if (next === 'last_n_days' || next === 'next_n_days') {
      onChange({
        __cond: true,
        op: 'date_relative',
        value: { preset: next as RelativeDatePreset, days: relDays },
      });
    } else if (next === 'eq') {
      onChange(exactDay ? { __cond: true, op: 'eq', value: exactDay } : undefined);
    } else {
      onChange(undefined);
    }
  };

  const modeSelect = (
    <Select value={mode} onValueChange={(v) => switchMode(v as DateMode)}>
      <SelectTrigger className="h-8 w-[7.75rem] shrink-0 px-2 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="between" className="text-xs">
          {s.panel.dateRange}
        </SelectItem>
        <SelectItem value="eq" className="text-xs">
          {s.panel.exactDate}
        </SelectItem>
        <SelectItem value="today" className="text-xs">
          {s.relativeDates.today}
        </SelectItem>
        <SelectItem value="this_week" className="text-xs">
          {s.relativeDates.this_week}
        </SelectItem>
        <SelectItem value="this_month" className="text-xs">
          {s.relativeDates.this_month}
        </SelectItem>
        <SelectItem value="last_n_days" className="text-xs">
          {s.relativeDates.last_n_days}
        </SelectItem>
        <SelectItem value="next_n_days" className="text-xs">
          {s.relativeDates.next_n_days}
        </SelectItem>
        <SelectItem value="empty" className="text-xs">
          {s.shortOperators.empty}
        </SelectItem>
        <SelectItem value="not_empty" className="text-xs">
          {s.shortOperators.not_empty}
        </SelectItem>
      </SelectContent>
    </Select>
  );

  // Режим «Диапазон»: два полноценных поля «С / По» во второй строке — полная дата влезает целиком.
  if (mode === 'between') {
    return (
      <div className="group/row flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">
            {def.label}
          </span>
          {modeSelect}
          <div className="min-w-0 flex-1" />
          {hideBtn}
        </div>
        <div
          className={
            hideBtn
              ? 'flex items-center gap-1.5 pr-[1.625rem] pl-[6.625rem]'
              : 'flex items-center gap-1.5 pl-[6.625rem]'
          }
        >
          <div className="min-w-0 flex-1">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={`${def.label}: ${ui.filters.dateFrom}`}
              placeholder={ui.filters.dateFrom}
              value={dayToDate(range.from)}
              onChange={(date) => {
                const next = { ...range, from: dateToDay(date) };
                onChange(
                  !next.from && !next.to ? undefined : { __cond: true, op: 'between', value: next },
                );
              }}
            />
          </div>
          <div className="min-w-0 flex-1">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={`${def.label}: ${ui.filters.dateTo}`}
              placeholder={ui.filters.dateTo}
              value={dayToDate(range.to)}
              onChange={(date) => {
                const next = { ...range, to: dateToDay(date) };
                onChange(
                  !next.from && !next.to ? undefined : { __cond: true, op: 'between', value: next },
                );
              }}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      {modeSelect}
      {mode === 'eq' ? (
        <div className="min-w-0 flex-1">
          <DateTimePicker
            withTime={false}
            format="full"
            ariaLabel={def.label}
            placeholder={s.panel.exactDate}
            value={dayToDate(exactDay)}
            onChange={(date) => {
              const d = dateToDay(date);
              onChange(d ? { __cond: true, op: 'eq', value: d } : undefined);
            }}
          />
        </div>
      ) : mode === 'last_n_days' || mode === 'next_n_days' ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Input
            type="number"
            min={1}
            max={365}
            value={relDays}
            onChange={(e) => {
              const n = Math.max(1, Math.min(365, Number(e.target.value) || 1));
              onChange({
                __cond: true,
                op: 'date_relative',
                value: { preset: mode, days: n },
              });
            }}
            className="h-8 w-20 text-xs tabular-nums"
          />
          <span className="text-xs text-muted-foreground">{s.panel.daysLabel}</span>
        </div>
      ) : (
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {mode === 'empty' || mode === 'not_empty' ? s.operators[mode] : s.relativeDates[mode]}
        </span>
      )}
      {hideBtn}
    </div>
  );
}

/** Преобразует `YYYY-MM-DD` в локальную полночь для `DateTimePicker`. */
export function dayToDate(day: string | undefined): Date | null {
  if (!day) return null;
  const [y, m, d] = day.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}

/** Преобразует `Date` из `DateTimePicker` в календарный день `YYYY-MM-DD`. */
export function dateToDay(date: Date | null): string | undefined {
  if (!date) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
