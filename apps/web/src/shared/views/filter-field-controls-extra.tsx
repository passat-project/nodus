import { useState, type ReactNode } from 'react';
import { filtersStrings, type ActorToken, type FilterOp } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';

import { SubjectPicker } from '../ui/subject-picker/subject-picker-popover.js';
import { EntityRefFilterPicker } from './entity-ref-filter-picker.js';
import { CompactOpSelect } from './filter-field-operators.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type FilterConditionValue,
  type FilterFieldDef,
  type FilterValue,
  type NumberRangeValue,
} from './list-filters.js';

/** Преобразует сырое значение фильтра субъекта в структурированное условие с токенами. */
export function toActorCondition(value: FilterValue): FilterConditionValue {
  if (isFilterConditionValue(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const token: ActorToken = value === 'me' ? { kind: 'me' } : { kind: 'user', id: value };
    return { __cond: true, op: 'in', value: [token] };
  }
  return { __cond: true, op: 'in', value: [] };
}

/** Расширенный контрол фильтра по людям/отделам/ролям с выбором оператора. */
export function FilterPersonControl<T>({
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
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const cond = toActorCondition(value);
  const hasActive = isActiveFilter(value);
  const op: FilterOp = def.simpleOnly
    ? 'in'
    : hasActive
      ? cond.op === 'not_in' || cond.op === 'empty' || cond.op === 'not_empty'
        ? cond.op
        : 'in'
      : draftOp === 'in' || draftOp === 'not_in'
        ? draftOp
        : 'in';
  const tokens = Array.isArray(cond.value) ? (cond.value as readonly ActorToken[]) : [];
  return (
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      {!def.simpleOnly ? (
        <CompactOpSelect
          value={op}
          options={['in', 'not_in', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty') {
              setDraftOp(null);
              onChange({ __cond: true, op: nextOp });
            } else {
              setDraftOp(nextOp);
              onChange(
                tokens.length > 0
                  ? { __cond: true, op: nextOp, value: tokens, labels: cond.labels }
                  : undefined,
              );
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

/** Контрол фильтра по связанным сущностям (`entityRef`) с операторами включения. */
export function FilterEntityRefControl<T>({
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
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const cond = isFilterConditionValue(value) ? value : null;
  const hasActive = isActiveFilter(value);
  const op: FilterOp = def.simpleOnly
    ? 'in'
    : hasActive
      ? cond?.op === 'not_in' || cond?.op === 'empty' || cond?.op === 'not_empty'
        ? cond.op
        : 'in'
      : draftOp === 'in' || draftOp === 'not_in'
        ? draftOp
        : 'in';
  const ids = Array.isArray(cond?.value)
    ? (cond.value as readonly string[])
    : typeof value === 'string'
      ? [value]
      : [];
  return (
    <div className="group/row flex items-center gap-1.5">
      <span className="w-[6.25rem] shrink-0 text-body-xs text-muted-foreground">{def.label}</span>
      {!def.simpleOnly ? (
        <CompactOpSelect
          value={op}
          options={['in', 'not_in', 'empty', 'not_empty']}
          onChange={(nextOp) => {
            if (nextOp === 'empty' || nextOp === 'not_empty') {
              setDraftOp(null);
              onChange({ __cond: true, op: nextOp });
            } else {
              setDraftOp(nextOp);
              onChange(
                ids.length > 0
                  ? { __cond: true, op: nextOp, value: ids, labels: cond?.labels }
                  : undefined,
              );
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
          <EntityRefFilterPicker
            refKind={def.refKind!}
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

/** Расширенный числовой контрол фильтра с операторами сравнения и диапазона. */
export function FilterNumberRangeEnhancedControl<T>({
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
  const [draftOp, setDraftOp] = useState<FilterOp | null>(null);
  const cond = isFilterConditionValue(value) ? value : null;
  const hasActive = isActiveFilter(value);
  const op: FilterOp = def.simpleOnly
    ? 'between'
    : hasActive
      ? cond && ['eq', 'gt', 'lt', 'empty', 'not_empty', 'between'].includes(cond.op)
        ? cond.op
        : 'between'
      : draftOp && ['between', 'eq', 'gt', 'lt'].includes(draftOp)
        ? draftOp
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
      {!def.simpleOnly ? (
        <CompactOpSelect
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
              onChange({ __cond: true, op: nextOp, value: numVal ? Number(numVal) : undefined });
            }
          }}
        />
      ) : null}
      {op === 'empty' || op === 'not_empty' ? (
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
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
            className="h-8 flex-1 text-sm"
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
            className="h-8 flex-1 text-sm"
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
          className="h-8 flex-1 text-sm"
        />
      )}
      {hideBtn}
    </div>
  );
}
