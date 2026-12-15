import { useState, type ReactNode } from 'react';
import { filtersStrings, ui, type FilterOp } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import {
  isActiveFilter,
  isFilterConditionValue,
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
  // Черновик оператора открывает одиночный ввод (`eq`/`gt`/`lt`) и не даёт ему отскочить.
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const hasActive = isActiveFilter(value);

  if (def.type === 'numberRange') {
    const cond = isFilterConditionValue(value) ? value : null;
    const op: FilterOp = def.simpleOnly
      ? 'between'
      : hasActive
        ? cond && ['between', 'eq', 'gt', 'lt', 'empty', 'not_empty'].includes(cond.op)
          ? cond.op
          : 'between'
        : draftOp && ['between', 'eq', 'gt', 'lt'].includes(draftOp)
          ? draftOp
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
          {!def.simpleOnly ? (
            <MobileOpSelect
              value={op}
              options={['between', 'eq', 'gt', 'lt', 'empty', 'not_empty']}
              onChange={(nextOp) => {
                if (nextOp === 'empty' || nextOp === 'not_empty') {
                  setDraftOp(null);
                  onChange({ __cond: true, op: nextOp });
                } else if (nextOp === 'between') {
                  setDraftOp('between');
                  onChange(undefined);
                } else {
                  setDraftOp(nextOp);
                  onChange({
                    __cond: true,
                    op: nextOp,
                    value: numVal ? Number(numVal) : undefined,
                  });
                }
              }}
            />
          ) : null}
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
  const textOp: FilterOp = def.simpleOnly
    ? 'contains'
    : hasActive
      ? textCond && ['contains', 'eq', 'empty', 'not_empty'].includes(textCond.op)
        ? textCond.op
        : 'contains'
      : draftOp === 'contains' || draftOp === 'eq'
        ? draftOp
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
        {!def.simpleOnly ? (
          <MobileOpSelect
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
