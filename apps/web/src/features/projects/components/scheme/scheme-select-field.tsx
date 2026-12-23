import { useMemo, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import {
  EntityPickerOption,
  EntityPickerPopover,
} from '../../../../shared/ui/entity-picker-popover.js';

/** Элемент выпадающего списка настроек схемы проекта. */
export interface SchemeSelectOption {
  value: string;
  label: string;
  hint?: string;
}

/** Порог переключения со штатного компактного `Select` на `EntityPickerPopover` с поиском. */
const COMPACT_SELECT_LIMIT = 8;

/**
 * Единый выпадающий выбор в инспекторах схемы проекта:
 * - до 8 вариантов — штатный `@nodus/ui/components/select` с авто-высотой поповера
 *   (как в `StagePanel`, без пустого 320px списка на 2 пункта);
 * - более 8 вариантов — `EntityPickerPopover` с поиском без троеточий.
 */
export function SchemeSelectField({
  value,
  options,
  placeholder,
  ariaLabel,
  disabled = false,
  onChange,
}: {
  value: string | null;
  options: readonly SchemeSelectOption[];
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );
  // Поиск опций в пикере с fallback по раскладке клавиатуры.
  const filtered = useMemo(
    () =>
      filterWithLayoutFallback(
        options,
        query,
        (opt, needle) =>
          opt.label.toLowerCase().includes(needle) ||
          (opt.hint?.toLowerCase().includes(needle) ?? false),
      ),
    [options, query],
  );

  if (options.length <= COMPACT_SELECT_LIMIT) {
    return (
      <Select
        value={selected ? selected.value : ''}
        disabled={disabled}
        onValueChange={(next) => {
          if (next) onChange(next);
        }}
      >
        <SelectTrigger className="w-full min-w-0" aria-label={ariaLabel}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  const trigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn(
        'flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-transparent pr-2 pl-2.5 text-left text-sm transition-colors outline-none',
        'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-default disabled:opacity-50',
      )}
    >
      <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-muted-foreground')}>
        {selected ? selected.label : placeholder}
      </span>
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );

  if (disabled) return trigger;

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      trigger={trigger}
      triggerAriaLabel={ariaLabel}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.search}
      isEmpty={filtered.length === 0}
      emptyText={ui.common.empty}
    >
      {filtered.map((opt) => (
        <EntityPickerOption
          key={opt.value}
          selected={opt.value === value}
          onSelect={() => {
            onChange(opt.value);
            setOpen(false);
            setQuery('');
          }}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm">{opt.label}</span>
            {opt.hint ? (
              <span className="truncate text-xs text-muted-foreground">{opt.hint}</span>
            ) : null}
          </span>
          {opt.value === value ? (
            <Check className="size-4 shrink-0 text-primary" strokeWidth={2} aria-hidden />
          ) : null}
        </EntityPickerOption>
      ))}
    </EntityPickerPopover>
  );
}
