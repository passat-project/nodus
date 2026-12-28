import { ChevronDown, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterSmartSearch, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  MultiCheckBox,
  MultiPickerFooter,
} from '../custom-fields/editors/multi-picker-sections.js';
import { EntityPickerOption, EntityPickerPopover } from '../ui/entity-picker-popover.js';
import type { FilterOption } from './list-filters.js';

/**
 * Компактный мультиселект справочных опций для операторов `in` / `not_in`
 * в расширенном конструкторе фильтров (#1749).
 * Построен на каноничном `EntityPickerPopover` с чекбоксами и поиском.
 */
export function FilterMultiSelect({
  options,
  values,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
}: {
  options: readonly FilterOption[];
  values: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const close = () => {
    setOpen(false);
    setSearch('');
  };
  const selectedSet = useMemo(() => new Set(values), [values]);
  const optionByValue = useMemo(
    () => new Map(options.map((option) => [option.value, option] as const)),
    [options],
  );

  const query = search.trim();
  const filtered = useMemo(
    () => (query ? filterSmartSearch(options, query, (o) => o.label) : options),
    [options, query],
  );

  /** Переключает одно значение в списке выбранных. */
  function toggle(value: string) {
    const next = new Set(values);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange([...next]);
  }

  // Текстовая сводка выбранных значений в одну строку без растягивания строки правила.
  const selectedLabels = values.map(
    (v) => optionByValue.get(v)?.shortLabel ?? optionByValue.get(v)?.label ?? v,
  );
  const summary =
    selectedLabels.length === 0
      ? (placeholder ?? ui.filters.any)
      : selectedLabels.length <= 2
        ? selectedLabels.join(', ')
        : `${selectedLabels[0]} +${selectedLabels.length - 1}`;

  return (
    <div className="relative flex w-full min-w-0 items-center">
      <EntityPickerPopover
        open={open}
        onOpenChange={(next) => {
          if (disabled) return;
          setOpen(next);
          if (!next) setSearch('');
        }}
        width="field"
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={ui.common.searchPlaceholder}
        searchAriaLabel={ariaLabel}
        triggerAriaLabel={ariaLabel}
        isEmpty={filtered.length === 0}
        emptyText={ui.filters.notFound}
        footer={
          values.length > 0 ? (
            <MultiPickerFooter count={values.length} onClear={() => onChange([])} onDone={close} />
          ) : undefined
        }
        trigger={
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            className={cn(
              'flex h-8 w-full min-w-0 items-center justify-between gap-1 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
              values.length > 0 && !disabled && 'pr-7',
              disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-accent/40',
            )}
          >
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                selectedLabels.length === 0 ? 'text-muted-foreground' : 'text-foreground',
              )}
              title={selectedLabels.join(', ') || undefined}
            >
              {summary}
            </span>
            {values.length === 0 || disabled ? (
              <ChevronDown
                className="size-[0.8rem] shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden
              />
            ) : null}
          </button>
        }
      >
        {filtered.map((option) => {
          const checked = selectedSet.has(option.value);
          return (
            <EntityPickerOption
              key={option.value}
              selected={checked}
              onSelect={() => toggle(option.value)}
            >
              <MultiCheckBox checked={checked} />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
            </EntityPickerOption>
          );
        })}
      </EntityPickerPopover>
      {values.length > 0 && !disabled ? (
        <button
          type="button"
          aria-label={`${ui.filters.reset}: ${ariaLabel}`}
          onClick={(event) => {
            event.stopPropagation();
            onChange([]);
          }}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-[0.8rem]" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
