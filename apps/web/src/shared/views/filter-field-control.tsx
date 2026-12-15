import { Trash2 } from 'lucide-react';
import { filtersStrings, ui, type ActorToken } from '@nodus/contracts';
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
import { SubjectPicker } from '../ui/subject-picker/subject-picker-popover.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import { EntityRefFilterPicker } from './entity-ref-filter-picker.js';
import { FilterCombobox } from './filter-combobox.js';
import {
  CompactOpSelect,
  dateToDay,
  dayToDate,
  EnhancedDateControl,
} from './filter-field-operators.js';
import { NumberRangeControl } from './filter-number-range.js';
import {
  isFilterConditionValue,
  type DateRangeValue,
  type FilterConditionValue,
  type FilterFieldDef,
  type FilterValue,
  type NumberRangeValue,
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
    const cond = toActorCondition(value);
    const op =
      cond.op === 'not_in' || cond.op === 'empty' || cond.op === 'not_empty' ? cond.op : 'in';
    const tokens = Array.isArray(cond.value) ? (cond.value as readonly ActorToken[]) : [];
    return (
      <div className="group/row flex items-center gap-1.5">
        <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        <CompactOpSelect
          value={op}
          options={['in', 'not_in', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else
              onChange(
                tokens.length > 0
                  ? { __cond: true, op: nextOp, value: tokens, labels: cond.labels }
                  : undefined,
              );
          }}
        />
        {op === 'empty' || op === 'not_empty' ? (
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {filtersStrings.operators[op]}
          </span>
        ) : (
          <div className="min-w-0 flex-1">
            <SubjectPicker
              tokens={tokens}
              labels={cond.labels}
              ariaLabel={def.label}
              onChange={(nextTokens, nextLabels) => {
                if (nextTokens.length === 0) onChange(undefined);
                else onChange({ __cond: true, op, value: nextTokens, labels: nextLabels });
              }}
            />
          </div>
        )}
        {hideBtn}
      </div>
    );
  }

  if (def.type === 'entityRef' && def.refKind) {
    const cond = isFilterConditionValue(value) ? value : null;
    const op =
      cond?.op === 'not_in' || cond?.op === 'empty' || cond?.op === 'not_empty' ? cond.op : 'in';
    const ids = Array.isArray(cond?.value)
      ? (cond.value as readonly string[])
      : typeof value === 'string'
        ? [value]
        : [];
    return (
      <div className="group/row flex items-center gap-1.5">
        <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        <CompactOpSelect
          value={op}
          options={['in', 'not_in', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else
              onChange(
                ids.length > 0
                  ? { __cond: true, op: nextOp, value: ids, labels: cond?.labels }
                  : undefined,
              );
          }}
        />
        {op === 'empty' || op === 'not_empty' ? (
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {filtersStrings.operators[op]}
          </span>
        ) : (
          <div className="min-w-0 flex-1">
            <EntityRefFilterPicker
              refKind={def.refKind}
              registryId={def.refRegistryId}
              selectedIds={ids}
              labels={cond?.labels}
              ariaLabel={def.label}
              onChange={(nextIds, nextLabels) => {
                if (nextIds.length === 0) onChange(undefined);
                else onChange({ __cond: true, op, value: nextIds, labels: nextLabels });
              }}
            />
          </div>
        )}
        {hideBtn}
      </div>
    );
  }

  if (def.type === 'select' || def.type === 'person') {
    const isClosedSlice = def.id === CLOSED_SLICE_FIELD_ID;
    const cond = isFilterConditionValue(value) ? value : null;
    const op =
      !isClosedSlice && (cond?.op === 'ne' || cond?.op === 'empty' || cond?.op === 'not_empty')
        ? cond.op
        : 'eq';
    const strVal =
      cond && typeof cond.value === 'string'
        ? cond.value
        : typeof value === 'string'
          ? value
          : undefined;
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
            <SelectTrigger className="h-8 w-[7.75rem] shrink-0 px-2 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__" className="text-xs">
                {ui.filters.any}
              </SelectItem>
              {(def.options ?? []).map((opt) => (
                <SelectItem key={opt.value} value={opt.value} className="text-xs">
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
        {enhanced && !isClosedSlice ? (
          <CompactOpSelect
            value={op}
            options={['eq', 'ne', 'empty', 'not_empty']}
            onChange={(nextOp) => {
              if (nextOp === 'empty' || nextOp === 'not_empty')
                onChange({ __cond: true, op: nextOp });
              else if (strVal)
                onChange(nextOp === 'eq' ? strVal : { __cond: true, op: 'ne', value: strVal });
              else onChange(undefined);
            }}
          />
        ) : null}
        {op === 'empty' || op === 'not_empty' ? (
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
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
    const cond = isFilterConditionValue(value) ? value : null;
    const op =
      cond && ['eq', 'gt', 'lt', 'empty', 'not_empty', 'between'].includes(cond.op)
        ? cond.op
        : 'between';
    const rangeVal: NumberRangeValue =
      cond && cond.op === 'between' && typeof cond.value === 'object' && cond.value !== null
        ? (cond.value as NumberRangeValue)
        : !cond && typeof value === 'object' && value !== null
          ? (value as NumberRangeValue)
          : {};
    const numVal = cond && typeof cond.value === 'number' ? String(cond.value) : '';
    return (
      <div className="group/row flex items-center gap-1.5">
        <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
        <CompactOpSelect
          value={op}
          options={['between', 'eq', 'gt', 'lt', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else if (nextOp === 'between') onChange(undefined);
            else onChange({ __cond: true, op: nextOp, value: numVal ? Number(numVal) : undefined });
          }}
        />
        {op === 'empty' || op === 'not_empty' ? (
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {filtersStrings.operators[op]}
          </span>
        ) : op === 'between' ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <Input
              type="number"
              value={rangeVal.from ?? ''}
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value);
                onChange(
                  n === undefined && rangeVal.to === undefined
                    ? undefined
                    : { __cond: true, op: 'between', value: { ...rangeVal, from: n } },
                );
              }}
              placeholder={filtersStrings.panel.fromPlaceholder}
              className="h-8 flex-1 text-xs"
            />
            <Input
              type="number"
              value={rangeVal.to ?? ''}
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value);
                onChange(
                  rangeVal.from === undefined && n === undefined
                    ? undefined
                    : { __cond: true, op: 'between', value: { ...rangeVal, to: n } },
                );
              }}
              placeholder={filtersStrings.panel.toPlaceholder}
              className="h-8 flex-1 text-xs"
            />
          </div>
        ) : (
          <Input
            type="number"
            value={numVal}
            onChange={(e) => {
              const n = e.target.value === '' ? undefined : Number(e.target.value);
              onChange(n === undefined ? undefined : { __cond: true, op, value: n });
            }}
            placeholder={filtersStrings.advanced.enterValue}
            className="h-8 flex-1 text-xs"
          />
        )}
        {hideBtn}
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
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      {enhanced ? (
        <CompactOpSelect
          value={textOp}
          options={['contains', 'eq', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty')
              onChange({ __cond: true, op: nextOp });
            else onChange(textStr ? { __cond: true, op: nextOp, value: textStr } : undefined);
          }}
        />
      ) : null}
      {textOp === 'empty' || textOp === 'not_empty' ? (
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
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

function toActorCondition(value: FilterValue): FilterConditionValue {
  if (isFilterConditionValue(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const token: ActorToken = value === 'me' ? { kind: 'me' } : { kind: 'user', id: value };
    return { __cond: true, op: 'in', value: [token] };
  }
  return { __cond: true, op: 'in', value: [] };
}
