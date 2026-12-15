import { ChevronRight, Trash2, X } from 'lucide-react';
import { filtersStrings, ui, type ActorToken } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { EntityRefFilterPicker } from './entity-ref-filter-picker.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import {
  actorTokenChipText,
  isFilterConditionValue,
  type FilterConditionValue,
  type FilterFieldDef,
  type FilterValue,
} from './list-filters.js';
import { MobileFilterField } from './mobile-filter-field.js';
import {
  MobileEnhancedDateField,
  MobileEnhancedScalarField,
  MobileOpSelect,
} from './mobile-filter-range-fields.js';

/** Приводит значение поля-сотрудника к `FilterConditionValue` с массивом `ActorToken`. */
function toActorCondition(value: FilterValue): FilterConditionValue {
  if (isFilterConditionValue(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const token: ActorToken = value === 'me' ? { kind: 'me' } : { kind: 'user', id: value };
    return { __cond: true, op: 'in', value: [token] };
  }
  return { __cond: true, op: 'in', value: [] };
}

/**
 * Усиленное поле фильтра для мобильной шторки в режиме `workspace` (#1319):
 * поддерживает операторы, `MobileSubjectPickerSheet`, `EntityRefFilterPicker`,
 * относительные даты, срез «Завершённые» и скрытие поля иконкой корзинки `Trash2`.
 */
export function MobileFilterFieldEnhanced<T>({
  def,
  value,
  onChange,
  onHide,
  onOpenSelect,
  onOpenSubjectPicker,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  onChange: (v: FilterValue) => void;
  onHide?: () => void;
  onOpenSelect: () => void;
  onOpenSubjectPicker: () => void;
}) {
  if (def.type === 'toggle') {
    return (
      <MobileFilterField def={def} value={value} onChange={onChange} onOpenSelect={onOpenSelect} />
    );
  }

  const hideBtn = onHide ? (
    <button
      type="button"
      data-compact-btn=""
      onClick={onHide}
      aria-label={`${filtersStrings.panel.hideField}: ${def.label}`}
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-danger"
    >
      <Trash2 className="size-4" strokeWidth={1.75} />
    </button>
  ) : null;

  if (def.id === CLOSED_SLICE_FIELD_ID) {
    const strVal = typeof value === 'string' ? value : undefined;
    return (
      <div className="flex flex-col gap-1.5 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">{def.label}</span>
          {hideBtn}
        </div>
        <Select
          value={strVal ?? '__all__'}
          onValueChange={(next) => onChange(next === '__all__' ? undefined : next)}
        >
          <SelectTrigger className="h-11 w-full rounded-xl text-sm">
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
      </div>
    );
  }

  if (def.type === 'person') {
    const cond = toActorCondition(value);
    const op =
      cond.op === 'not_in' || cond.op === 'empty' || cond.op === 'not_empty' ? cond.op : 'in';
    const tokens = Array.isArray(cond.value) ? (cond.value as readonly ActorToken[]) : [];
    const summary =
      tokens.length === 0
        ? filtersStrings.subjectPicker.placeholder
        : tokens.length === 1
          ? actorTokenChipText(tokens[0]!, cond.labels)
          : `${actorTokenChipText(tokens[0]!, cond.labels)} +${tokens.length - 1}`;

    return (
      <div className="flex flex-col gap-1.5 py-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
            {def.label}
          </span>
          <MobileOpSelect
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
          {hideBtn}
        </div>
        {op === 'empty' || op === 'not_empty' ? null : (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenSubjectPicker}
              aria-label={def.label}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-input bg-transparent px-3 text-left text-sm active:bg-accent"
            >
              <span
                className={cn(
                  'truncate',
                  tokens.length > 0 ? 'font-medium text-foreground' : 'text-muted-foreground',
                )}
              >
                {summary}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
            </button>
            {tokens.length > 0 ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => onChange(undefined)}
                aria-label={`${ui.filters.reset}: ${def.label}`}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground active:text-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        )}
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
      <div className="flex flex-col gap-1.5 py-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
            {def.label}
          </span>
          <MobileOpSelect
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
          {hideBtn}
        </div>
        {op === 'empty' || op === 'not_empty' ? null : (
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
        )}
      </div>
    );
  }

  if (def.type === 'select') {
    const cond = isFilterConditionValue(value) ? value : null;
    const op =
      cond?.op === 'ne' || cond?.op === 'empty' || cond?.op === 'not_empty' ? cond.op : 'eq';
    const strVal =
      cond && typeof cond.value === 'string'
        ? cond.value
        : typeof value === 'string'
          ? value
          : undefined;
    const selected = strVal ? (def.options ?? []).find((o) => o.value === strVal) : undefined;

    return (
      <div className="flex flex-col gap-1.5 py-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
            {def.label}
          </span>
          <MobileOpSelect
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
          {hideBtn}
        </div>
        {op === 'empty' || op === 'not_empty' ? null : (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenSelect}
              aria-label={def.label}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-input bg-transparent px-3 text-left text-sm active:bg-accent"
            >
              <span
                className={cn(
                  'truncate',
                  selected ? 'font-medium text-foreground' : 'text-muted-foreground',
                )}
              >
                {selected ? selected.label : (def.placeholder ?? ui.filters.any)}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
            </button>
            {selected ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => onChange(undefined)}
                aria-label={`${ui.filters.reset}: ${def.label}`}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground active:text-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        )}
      </div>
    );
  }

  if (def.type === 'dateRange') {
    return (
      <MobileEnhancedDateField def={def} value={value} onChange={onChange} hideBtn={hideBtn} />
    );
  }

  return (
    <MobileEnhancedScalarField def={def} value={value} onChange={onChange} hideBtn={hideBtn} />
  );
}
