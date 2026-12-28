import { Check, Search, X } from 'lucide-react';
import { filterWithLayoutFallback, listsStrings, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge, AbsenceStatusCompact } from '../absences/absence-badge.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { buildSelectFilterValue, extractSelectValues } from './filter-select-enhanced-control.js';
import {
  isFilterConditionValue,
  sameFilterState,
  type FilterFieldDef,
  type FilterState,
  type FilterValue,
} from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Порог количества вариантов, начиная с которого в drill-down списке показывается поиск. */
const SEARCH_THRESHOLD = 6;

/** Горизонтальная лента быстрых пресетов в верхней части шторки мобильных фильтров (#1283). */
export function MobileFilterPresetsStrip({
  presets,
  filters,
  onSelect,
}: {
  presets: readonly FilterPreset[];
  filters: FilterState;
  onSelect: (state: FilterState, presetId?: string) => void;
}) {
  if (presets.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-b border-border/70 py-3">
      <div className="px-4">
        <NodeLabel label={ui.mobile.sheet.filtersPresetsTitle} />
      </div>
      <div
        data-no-scrollbar
        className="flex flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-0.5"
      >
        {presets.map((preset) => {
          const active = sameFilterState(filters, preset.state);
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(preset.state, preset.id)}
              className={cn(
                'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors',
                active
                  ? 'border-primary/40 bg-primary/12 text-primary'
                  : 'border-border bg-muted/40 text-foreground active:bg-accent',
              )}
            >
              {active ? <Check className="size-3.5 shrink-0" strokeWidth={2} /> : null}
              <span>{preset.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Секция удалённых атрибутов в шторке мобильных фильтров (позволяет сбросить устаревший фильтр). */
export function MobileFilterRemovedFields({
  fieldIds,
  onClear,
}: {
  fieldIds: readonly string[];
  onClear: (fieldId: string) => void;
}) {
  if (fieldIds.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 pt-3">
      <NodeLabel label={ui.filters.groupFields} />
      {fieldIds.map((fieldId) => (
        <div
          key={fieldId}
          className="flex h-10 items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 text-xs text-muted-foreground"
        >
          <span className="truncate line-through">{listsStrings.removedFieldLabel}</span>
          <button
            type="button"
            data-compact-btn=""
            onClick={() => onClear(fieldId)}
            aria-label={`${ui.filters.reset}: ${listsStrings.removedFieldLabel}`}
            className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground active:text-foreground"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Вложенный drill-down список вариантов поля с поиском, группировкой по `option.group` и опциональным мультивыбором (#1962). */
export function MobileFilterDrillDown<T>({
  def,
  value,
  query,
  multi = false,
  multiOp = 'in',
  onQueryChange,
  onSelect,
}: {
  def: FilterFieldDef<T>;
  value: FilterValue;
  query: string;
  /** Режим множественного выбора списковых опций (не закрывает список после клика). */
  multi?: boolean;
  /** Оператор включения/исключения для мультивыбора (`in` | `not_in`). */
  multiOp?: 'in' | 'not_in';
  onQueryChange: (next: string) => void;
  onSelect: (nextValue: FilterValue) => void;
}) {
  const options = def.options ?? [];
  const showSearch = def.type === 'person' || options.length > SEARCH_THRESHOLD;
  const q = query.trim();
  const filtered = q
    ? filterWithLayoutFallback(
        options,
        q,
        (o, needle) =>
          o.label.toLowerCase().includes(needle) ||
          (o.group?.toLowerCase().includes(needle) ?? false) ||
          (o.shortLabel?.toLowerCase().includes(needle) ?? false),
      )
    : options;
  const cond = isFilterConditionValue(value) ? value : null;
  const selectedValues = extractSelectValues(value);
  const selectedSet = new Set(selectedValues);
  const currentValue = selectedValues[0] ?? '';
  const op = cond?.op === 'ne' || cond?.op === 'not_in' ? 'ne' : 'eq';
  const effectiveMultiOp: 'in' | 'not_in' =
    cond?.op === 'ne' || cond?.op === 'not_in' ? 'not_in' : multiOp;

  /** Переключает опцию в мультивыборе или выбирает единственное значение. */
  const handlePickOption = (optionValue: string) => {
    if (!multi) {
      onSelect(op === 'ne' ? { __cond: true, op: 'ne', value: optionValue } : optionValue);
      return;
    }
    const next = new Set(selectedValues);
    if (next.has(optionValue)) next.delete(optionValue);
    else next.add(optionValue);
    onSelect(buildSelectFilterValue(effectiveMultiOp, [...next]));
  };

  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex flex-col gap-2 bg-popover px-4 py-2.5 empty:hidden">
        {showSearch ? (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder={ui.common.search}
              aria-label={ui.common.search}
              className="h-10 rounded-xl pr-10 pl-9 text-base"
            />
            {query ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => onQueryChange('')}
                aria-label={ui.filters.reset}
                className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div role="listbox" aria-label={def.label} className="flex flex-col gap-0.5 p-2">
        {!q ? (
          <button
            type="button"
            role="option"
            aria-selected={selectedValues.length === 0}
            onClick={() => onSelect(undefined)}
            className={cn(
              'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
              selectedValues.length === 0
                ? 'bg-accent/55 font-medium text-foreground'
                : 'text-foreground',
            )}
          >
            <span className="min-w-0 flex-1">{ui.filters.any}</span>
            {selectedValues.length === 0 ? (
              <Check className="size-4 shrink-0 text-primary" />
            ) : null}
          </button>
        ) : null}

        {filtered.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {ui.filters.notFound}
          </p>
        ) : (
          filtered.map((option, idx) => {
            const selected = multi ? selectedSet.has(option.value) : currentValue === option.value;
            const showGroupHeader =
              option.group !== undefined && option.group !== filtered[idx - 1]?.group;
            return (
              <div key={option.value} className="flex flex-col">
                {showGroupHeader ? (
                  <div className="px-3.5 pt-3 pb-1">
                    <NodeLabel label={option.group!} />
                  </div>
                ) : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => handlePickOption(option.value)}
                  className={cn(
                    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                    selected ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
                  )}
                >
                  {option.avatarUrl !== undefined ? (
                    <PersonAvatar
                      name={option.label}
                      avatarUrl={option.avatarUrl}
                      decorative
                      className="size-7 shrink-0"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1 break-words">
                    {option.shortLabel ?? option.label}
                  </span>
                  {option.avatarUrl !== undefined ? <AbsenceBadge userId={option.value} /> : null}
                  {option.avatarUrl !== undefined ? (
                    <AbsenceStatusCompact userId={option.value} />
                  ) : null}
                  {selected ? <Check className="size-4 shrink-0 text-primary" /> : null}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/** Нижняя панель кнопок «Сбросить» / «Готово» мобильной шторки фильтров (I5). */
export function MobileFilterSheetFooter({
  hasAnyActive,
  onReset,
  onDone,
}: {
  hasAnyActive: boolean;
  onReset: () => void;
  onDone: () => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <Button
        type="button"
        variant="outline"
        disabled={!hasAnyActive}
        className="h-11 px-4"
        onClick={onReset}
      >
        {ui.filters.reset}
      </Button>
      <Button type="button" className="h-11 flex-1" onClick={onDone}>
        {ui.mobile.sheet.filtersDone}
      </Button>
    </div>
  );
}
