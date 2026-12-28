import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { filtersStrings, ui, type FilterOp } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { DateTimePicker } from '../ui/date-time-picker.js';
import { FilterCombobox } from './filter-combobox.js';
import {
  FilterEntityRefControl,
  FilterNumberRangeEnhancedControl,
  FilterPersonControl,
} from './filter-field-controls-extra.js';
import { FilterSelectEnhancedControl } from './filter-select-enhanced-control.js';
import {
  CompactOpSelect,
  dateToDay,
  dayToDate,
  EnhancedDateControl,
} from './filter-field-operators.js';
import { NumberRangeControl } from './filter-number-range.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type DateRangeValue,
  type FilterFieldDef,
  type FilterValue,
} from './list-filters.js';

/**
 * Контрол одного поля быстрого поповера (#435, #1319):
 * сохраняет `toggle` (слои календаря #1495) 1:1; при `enhanced=true` включает
 * простые операторы на строках, `SubjectPicker`, `EntityRefFilterPicker` и скрытие поля.
 */
export function FilterFieldControl<T>({
  def,
  value,
  onChange,
  enhanced = false,
  onHide,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  enhanced?: boolean;
  onHide?: () => void;
}) {
  // Локальный черновик оператора удерживает выбор (`ne`, `eq`, ...) на пустом поле до ввода значения.
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);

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

  /** Кнопка скрытия необязательного поля из быстрой панели. */
  const hideBtn = onHide ? (
    <button
      type="button"
      onClick={onHide}
      aria-label={`${filtersStrings.panel.hideField}: ${def.label}`}
      title={filtersStrings.panel.hideField}
      className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-danger"
    >
      <Trash2 className="size-3" strokeWidth={1.75} />
    </button>
  ) : null;

  if (def.type === 'person' && enhanced) {
    return <FilterPersonControl def={def} value={value} onChange={onChange} hideBtn={hideBtn} />;
  }

  if (def.type === 'entityRef' && def.refKind) {
    return <FilterEntityRefControl def={def} value={value} onChange={onChange} hideBtn={hideBtn} />;
  }

  if (def.type === 'select' || def.type === 'person') {
    const isClosedSlice = def.id === CLOSED_SLICE_FIELD_ID;
    // Расширенные списковые поля (кроме булевых, служебных и среза завершённых) поддерживают мультивыбор (#1962).
    if (
      def.type === 'select' &&
      enhanced &&
      !isClosedSlice &&
      !def.simpleOnly &&
      !def.booleanValue
    ) {
      return (
        <FilterSelectEnhancedControl
          def={def}
          value={value}
          onChange={onChange}
          hideBtn={hideBtn}
        />
      );
    }
    const cond = isFilterConditionValue(value) ? value : null;
    const strVal =
      cond && typeof cond.value === 'string'
        ? cond.value
        : typeof value === 'string'
          ? value
          : undefined;
    const hasActive = isActiveFilter(value);
    const op: FilterOp = def.simpleOnly
      ? 'eq'
      : !isClosedSlice
        ? hasActive
          ? cond?.op === 'ne' || cond?.op === 'empty' || cond?.op === 'not_empty'
            ? cond.op
            : 'eq'
          : draftOp === 'eq' || draftOp === 'ne'
            ? draftOp
            : 'eq'
        : 'eq';
    // Компактный селект среза «Завершённые» (14 / 30 / 90 дн. / Все) — шириной в колонку операторов.
    if (isClosedSlice && enhanced) {
      return (
        <div className="group/row flex items-center gap-1.5">
          <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">
            {def.label}
          </span>
          <Select
            value={strVal ?? '__all__'}
            onValueChange={(next) => onChange(next === '__all__' ? undefined : next)}
          >
            <SelectTrigger className="h-8 w-[8.5rem] shrink-0 px-2.5 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" side="bottom" align="start">
              <SelectItem value="__all__">{ui.filters.any}</SelectItem>
              {(def.options ?? []).map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="min-w-0 flex-1" />
          {hideBtn}
        </div>
      );
    }
    return (
      <div className="group/row flex items-center gap-1.5">
        <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        {enhanced && !isClosedSlice && !def.simpleOnly ? (
          <CompactOpSelect
            value={op}
            options={['eq', 'ne', 'empty', 'not_empty']}
            onChange={(nextOp) => {
              if (nextOp === 'empty' || nextOp === 'not_empty') {
                setDraftOp(null);
                onChange({ __cond: true, op: nextOp });
              } else {
                setDraftOp(nextOp);
                if (strVal)
                  onChange(nextOp === 'eq' ? strVal : { __cond: true, op: 'ne', value: strVal });
                else onChange(undefined);
              }
            }}
          />
        ) : null}
        {op === 'empty' || op === 'not_empty' ? (
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">
            {filtersStrings.operators[op]}
          </span>
        ) : (
          <div className="min-w-0 flex-1">
            <FilterCombobox
              options={def.options ?? []}
              value={strVal}
              onChange={(v) => {
                if (!v) onChange(undefined);
                else onChange(op === 'ne' ? { __cond: true, op: 'ne', value: v } : v);
              }}
              ariaLabel={def.label}
              placeholder={def.placeholder}
            />
          </div>
        )}
        {hideBtn}
      </div>
    );
  }

  if (def.type === 'dateRange') {
    if (enhanced)
      return <EnhancedDateControl def={def} value={value} onChange={onChange} hideBtn={hideBtn} />;
    const range: DateRangeValue =
      typeof value === 'object' && value !== undefined && !isFilterConditionValue(value)
        ? (value as DateRangeValue)
        : {};
    return (
      <div className="group/row flex items-center gap-2">
        <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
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
        {hideBtn}
      </div>
    );
  }

  if (def.type === 'numberRange') {
    if (!enhanced) return <NumberRangeControl def={def} value={value} onChange={onChange} />;
    return (
      <FilterNumberRangeEnhancedControl
        def={def}
        value={value}
        onChange={onChange}
        hideBtn={hideBtn}
      />
    );
  }

  const textCond = isFilterConditionValue(value) ? value : null;
  const textStr = textCond
    ? typeof textCond.value === 'string'
      ? textCond.value
      : ''
    : typeof value === 'string'
      ? value
      : '';
  const hasTextActive = isActiveFilter(value);
  const textOp: FilterOp = def.simpleOnly
    ? 'contains'
    : hasTextActive
      ? textCond && ['contains', 'eq', 'empty', 'not_empty'].includes(textCond.op)
        ? textCond.op
        : 'contains'
      : draftOp === 'contains' || draftOp === 'eq'
        ? draftOp
        : 'contains';
  return (
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      {enhanced && !def.simpleOnly ? (
        <CompactOpSelect
          value={textOp}
          options={['contains', 'eq', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty') {
              setDraftOp(null);
              onChange({ __cond: true, op: nextOp });
            } else {
              setDraftOp(nextOp);
              onChange(textStr ? { __cond: true, op: nextOp, value: textStr } : undefined);
            }
          }}
        />
      ) : null}
      {textOp === 'empty' || textOp === 'not_empty' ? (
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {filtersStrings.operators[textOp]}
        </span>
      ) : (
        <Input
          value={textStr}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) onChange(undefined);
            else onChange(enhanced ? { __cond: true, op: textOp, value: v } : v);
          }}
          placeholder={def.placeholder}
          className="h-8 flex-1 text-sm"
        />
      )}
      {hideBtn}
    </div>
  );
}
