import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { DateTimePicker } from '../ui/date-time-picker.js';
import { FilterCombobox } from './filter-combobox.js';
import { NumberRangeControl } from './filter-number-range.js';
import type { DateRangeValue, FilterFieldDef, FilterValue } from './list-filters.js';

/** Контрол одного поля фильтра по его типу: справочники — комбобокс с
 *  подсказками (модель Битрикс24), даты — диапазон, строка — инпут. */
export function FilterFieldControl<T>({
  def,
  value,
  onChange,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
}) {
  if (def.type === 'toggle') {
    const defaultChecked = def.defaultChecked ?? false;
    const onVal = def.checkedValue ?? 'show';
    const offVal = def.uncheckedValue ?? 'hide';
    const checked = value === onVal ? true : value === offVal ? false : defaultChecked;
    return (
      <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent/60">
        <Checkbox
          checked={checked}
          aria-label={def.label}
          onCheckedChange={(next) => {
            const nextBool = next === true;
            onChange(nextBool === defaultChecked ? undefined : nextBool ? onVal : offVal);
          }}
        />
        {def.dotClassName ? (
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', def.dotClassName)} />
        ) : null}
        <span className="min-w-0 flex-1 text-body-xs text-foreground select-none">{def.label}</span>
      </label>
    );
  }
  if (def.type === 'select' || def.type === 'person') {
    return (
      <label className="flex items-center gap-2">
        <span className="w-28 shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        <FilterCombobox
          options={def.options ?? []}
          value={typeof value === 'string' ? value : undefined}
          onChange={(v) => onChange(v)}
          ariaLabel={def.label}
          placeholder={def.placeholder}
        />
      </label>
    );
  }
  if (def.type === 'dateRange') {
    const range: DateRangeValue =
      typeof value === 'object' && value !== undefined ? (value as DateRangeValue) : {};
    return (
      <div className="flex items-center gap-2">
        <span className="w-28 shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        {/* Свой выбор даты (канон форм: нативный type=date запрещён), «только
            дата» — значение фильтра остаётся строкой дня YYYY-MM-DD. */}
        <div className="min-w-0 flex-1">
          <DateTimePicker
            withTime={false}
            format="full"
            ariaLabel={`${def.label}: ${ui.filters.dateFrom}`}
            placeholder={ui.filters.dateFrom}
            value={dayToDate(range.from)}
            onChange={(date) => onChange({ ...range, from: dateToDay(date) })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <DateTimePicker
            withTime={false}
            format="full"
            ariaLabel={`${def.label}: ${ui.filters.dateTo}`}
            placeholder={ui.filters.dateTo}
            value={dayToDate(range.to)}
            onChange={(date) => onChange({ ...range, to: dateToDay(date) })}
          />
        </div>
      </div>
    );
  }
  if (def.type === 'numberRange') {
    return <NumberRangeControl def={def} value={value} onChange={onChange} />;
  }
  return (
    <label className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      <Input
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value || undefined)}
        placeholder={def.placeholder}
        className="h-8 flex-1 text-sm"
      />
    </label>
  );
}

/** День фильтра (YYYY-MM-DD) ⇄ локальная полночь пикера «только дата». */
function dayToDate(day: string | undefined): Date | null {
  if (!day) return null;
  const [y, m, d] = day.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}

function dateToDay(date: Date | null): string | undefined {
  if (!date) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
