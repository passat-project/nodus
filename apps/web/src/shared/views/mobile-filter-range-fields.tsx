import { useState, type ReactNode } from 'react';
import {
  filtersStrings,
  ui,
  type ActorToken,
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
import { dateToDay, dayToDate } from './filter-field-operators.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type DateRangeValue,
  type FilterConditionValue,
  type FilterFieldDef,
  type FilterValue,
} from './list-filters.js';
import { MobileEnhancedScalarField, MobileOpSelect } from './mobile-filter-scalar-field.js';

export { MobileEnhancedScalarField, MobileOpSelect };

/** Приводит значение поля-сотрудника к `FilterConditionValue` с массивом `ActorToken`. */
export function toActorCondition(value: FilterValue): FilterConditionValue {
  if (isFilterConditionValue(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const token: ActorToken = value === 'me' ? { kind: 'me' } : { kind: 'user', id: value };
    return { __cond: true, op: 'in', value: [token] };
  }
  return { __cond: true, op: 'in', value: [] };
}

/** Вычисляет эффективный оператор мобильного поля с учётом `simpleOnly` и черновика. */
export function resolveFieldOp(
  value: FilterValue,
  simpleOnly: boolean | undefined,
  draftOp: FilterOp | null,
  defaultOp: 'in' | 'eq',
  altOp: 'not_in' | 'ne',
): FilterOp {
  if (simpleOnly) return defaultOp;
  const cond = isFilterConditionValue(value) ? value : null;
  if (isActiveFilter(value)) {
    return cond?.op === altOp || cond?.op === 'empty' || cond?.op === 'not_empty'
      ? cond.op
      : defaultOp;
  }
  return draftOp === defaultOp || draftOp === altOp ? draftOp : defaultOp;
}

/** Заголовок мобильного поля: подпись, опциональный выбор оператора и кнопка скрытия. */
export function MobileFieldHeader({
  label,
  simpleOnly,
  op,
  ops,
  onOpChange,
  hideBtn,
}: {
  label: string;
  simpleOnly?: boolean;
  op: FilterOp;
  ops: readonly FilterOp[];
  onOpChange: (next: FilterOp) => void;
  hideBtn: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">{label}</span>
      {!simpleOnly ? <MobileOpSelect value={op} options={ops} onChange={onOpChange} /> : null}
      {hideBtn}
    </div>
  );
}

/** Извлекает токены, подписи и оператор поля-субъекта для подшторки. */
export function readSubjectDraft(val: FilterValue, fallbackOp: 'in' | 'not_in') {
  const cond = isFilterConditionValue(val) ? val : null;
  const tokens: readonly ActorToken[] = Array.isArray(cond?.value)
    ? (cond.value as readonly ActorToken[])
    : typeof val === 'string' && val.length > 0
      ? [val === 'me' ? { kind: 'me' } : { kind: 'user', id: val }]
      : [];
  const op: 'in' | 'not_in' =
    cond?.op === 'not_in' ? 'not_in' : cond?.op === 'in' && tokens.length > 0 ? 'in' : fallbackOp;
  return { tokens, labels: cond?.labels, op };
}

/** Собирает список видимых и активных полей для мобильной шторки фильтров. */
export function computeMobileVisibleDefs<T>(
  defs: readonly FilterFieldDef<T>[],
  visibleFieldIds: readonly string[] | undefined,
  filters: Readonly<Record<string, FilterValue>>,
): FilterFieldDef<T>[] {
  if (!visibleFieldIds) return defs.filter((d) => !d.hidden);
  const byId = new Map(defs.map((d) => [d.id, d]));
  const seen = new Set<string>();
  const list: FilterFieldDef<T>[] = [];
  for (const id of visibleFieldIds) {
    const def = byId.get(id);
    if (def && !def.hidden && !seen.has(id)) {
      seen.add(id);
      list.push(def);
    }
  }
  for (const def of defs) {
    if (!def.hidden && !seen.has(def.id) && isActiveFilter(filters[def.id])) {
      seen.add(def.id);
      list.push(def);
    }
  }
  return list;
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
  // Черновик оператора удерживает выбор (`eq`/`gt`/`lt`) на пустом поле даты.
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const cond = isFilterConditionValue(value) ? value : null;
  const hasActive = isActiveFilter(value);
  const op: FilterOp = def.simpleOnly
    ? 'between'
    : hasActive
      ? cond &&
        ['between', 'date_relative', 'eq', 'gt', 'lt', 'empty', 'not_empty'].includes(cond.op)
        ? cond.op
        : 'between'
      : draftOp && ['between', 'eq', 'gt', 'lt'].includes(draftOp)
        ? draftOp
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
        {!def.simpleOnly ? (
          <MobileOpSelect
            value={op}
            options={['between', 'date_relative', 'eq', 'gt', 'lt', 'empty', 'not_empty']}
            onChange={(nextOp) => {
              if (nextOp === 'empty' || nextOp === 'not_empty') {
                setDraftOp(null);
                onChange({ __cond: true, op: nextOp });
              } else if (nextOp === 'date_relative') {
                setDraftOp(null);
                onChange({ __cond: true, op: 'date_relative', value: { preset: 'this_week' } });
              } else if (nextOp === 'between') {
                setDraftOp('between');
                onChange(undefined);
              } else {
                setDraftOp(nextOp);
                onChange({ __cond: true, op: nextOp, value: singleDay });
              }
            }}
          />
        ) : null}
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
