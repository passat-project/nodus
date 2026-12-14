import { useEffect, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../absences/absence-badge.js';
import { formatDurationClock } from '../lib/minutes.js';
import { DateTimePicker } from '../ui/date-time-picker.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { parseDurationFilter } from './filter-number-range.js';
import type {
  DateRangeValue,
  FilterFieldDef,
  FilterValue,
  NumberRangeValue,
} from './list-filters.js';

/** День фильтра (YYYY-MM-DD) → локальная полночь пикера даты. */
function dayToDate(day: string | undefined): Date | null {
  if (!day) return null;
  const [y, m, d] = day.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}

/** Локальная дата пикера → строка дня YYYY-MM-DD. */
function dateToDay(date: Date | null): string | undefined {
  if (!date) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Полноширинный диапазон чисел / продолжительности для мобильной шторки фильтров. */
function MobileNumberRangeField<T>({
  def,
  value,
  onChange,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
}) {
  const range: NumberRangeValue =
    typeof value === 'object' && value !== undefined ? (value as NumberRangeValue) : {};
  const duration = def.numberFormat === 'duration';
  const formatBound = (n: number | undefined) =>
    n === undefined ? '' : duration ? formatDurationClock(n) : String(n);

  const [fromText, setFromText] = useState(() => formatBound(range.from));
  const [toText, setToText] = useState(() => formatBound(range.to));

  const parse = (text: string): number | undefined => {
    const trimmed = text.trim();
    if (trimmed === '') return undefined;
    if (duration) return parseDurationFilter(trimmed);
    const n = Number(trimmed.replace(/[\s\u00a0]/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  };

  useEffect(() => {
    if (parse(fromText) !== range.from) setFromText(formatBound(range.from));
    if (parse(toText) !== range.to) setToText(formatBound(range.to));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- синхронизация при внешнем сбросе/пресете
  }, [range.from, range.to, duration]);

  const emit = (from: string, to: string) => {
    const next = { from: parse(from), to: parse(to) };
    onChange(next.from === undefined && next.to === undefined ? undefined : next);
  };

  return (
    <div className="grid grid-cols-2 gap-2">
      <Input
        value={fromText}
        inputMode={duration ? 'text' : 'decimal'}
        placeholder={ui.filters.numberFrom}
        aria-label={`${def.label}: ${ui.filters.numberFrom}`}
        onChange={(e) => {
          setFromText(e.target.value);
          emit(e.target.value, toText);
        }}
        className="h-11 rounded-xl text-sm tabular-nums"
      />
      <Input
        value={toText}
        inputMode={duration ? 'text' : 'decimal'}
        placeholder={ui.filters.numberTo}
        aria-label={`${def.label}: ${ui.filters.numberTo}`}
        onChange={(e) => {
          setToText(e.target.value);
          emit(fromText, e.target.value);
        }}
        className="h-11 rounded-xl text-sm tabular-nums"
      />
    </div>
  );
}

/**
 * Одноколоночное поле фильтра в мобильной шторке (`< 768px`, #1283):
 * подпись всегда НАД полем, сам контрол занимает 100% ширины (высота 44px),
 * справочники и сотрудники открываются полноширинным drill-down списком внутри шторки,
 * диапазоны дат и чисел делятся на две равные широкие колонки без обрезки.
 */
export function MobileFilterField<T>({
  def,
  value,
  onChange,
  onOpenSelect,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  /** Открыть полноширинный экран выбора варианта для полей `select`/`person`. */
  onOpenSelect: () => void;
}) {
  if (def.type === 'toggle') {
    const defaultChecked = def.defaultChecked ?? false;
    const onVal = def.checkedValue ?? 'show';
    const offVal = def.uncheckedValue ?? 'hide';
    const checked = value === onVal ? true : value === offVal ? false : defaultChecked;
    return (
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-2 transition-colors active:bg-accent">
        <Checkbox
          checked={checked}
          aria-label={def.label}
          onCheckedChange={(next) => {
            const nextBool = next === true;
            onChange(nextBool === defaultChecked ? undefined : nextBool ? onVal : offVal);
          }}
        />
        {def.dotClassName ? (
          <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', def.dotClassName)} />
        ) : null}
        <span className="min-w-0 flex-1 text-sm text-foreground select-none">{def.label}</span>
      </label>
    );
  }
  if (def.type === 'select' || def.type === 'person') {
    const selected =
      typeof value === 'string' ? (def.options ?? []).find((o) => o.value === value) : undefined;
    return (
      <div className="flex w-full items-center border-b border-border/60">
        <button
          type="button"
          onClick={onOpenSelect}
          aria-label={def.label}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-1 text-left text-sm"
        >
          <span className="mr-auto flex-1 font-medium">{def.label}</span>
          {selected && selected.avatarUrl !== undefined ? (
            <PersonAvatar
              name={selected.label}
              avatarUrl={selected.avatarUrl}
              decorative
              className="size-6 shrink-0"
            />
          ) : null}
          <span
            className={cn(
              'max-w-[48%] break-words text-right',
              selected ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}
          >
            {selected ? selected.label : (def.placeholder ?? ui.filters.any)}
          </span>
          {selected && selected.avatarUrl !== undefined ? (
            <AbsenceBadge userId={selected.value} />
          ) : null}
          {!selected ? <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" /> : null}
        </button>
        {selected ? (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            aria-label={`${ui.filters.reset}: ${def.label}`}
            className="flex size-10 shrink-0 items-center justify-center rounded-r-xl text-muted-foreground active:text-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    );
  }

  if (def.type === 'dateRange') {
    const range: DateRangeValue =
      typeof value === 'object' && value !== undefined ? (value as DateRangeValue) : {};
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">{def.label}</span>
        <div className="grid grid-cols-2 gap-2">
          <div className="min-w-0">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={`${def.label}: ${ui.filters.dateFrom}`}
              placeholder={ui.filters.dateFrom}
              clearLabel={ui.filters.reset}
              value={dayToDate(range.from)}
              onChange={(date) => onChange({ ...range, from: dateToDay(date) })}
            />
          </div>
          <div className="min-w-0">
            <DateTimePicker
              withTime={false}
              format="full"
              ariaLabel={`${def.label}: ${ui.filters.dateTo}`}
              placeholder={ui.filters.dateTo}
              clearLabel={ui.filters.reset}
              value={dayToDate(range.to)}
              onChange={(date) => onChange({ ...range, to: dateToDay(date) })}
            />
          </div>
        </div>
      </div>
    );
  }

  if (def.type === 'numberRange') {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">{def.label}</span>
        <MobileNumberRangeField def={def} value={value} onChange={onChange} />
      </div>
    );
  }

  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{def.label}</span>
      <Input
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        placeholder={def.placeholder ?? ui.filters.any}
        className="h-11 w-full rounded-xl text-sm"
      />
    </label>
  );
}
