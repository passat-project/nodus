import { Check, ChevronDown, Filter, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterSmartSearch, ui, type DashboardGlobalFilterConfig } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../lib/use-mobile.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { MobileOptionPicker } from '../../ui/mobile-option-picker.js';
import { PersonAvatar } from '../../ui/person-avatar.js';
import { ProjectIdentityIcon } from '../../ui/project-identity-icon.js';
import {
  GlobalFilterOptionContent,
  optionTooltip,
  type GlobalFilterOption,
} from './dashboard-global-filter-option.js';

export type { GlobalFilterOption };

/** Измерения, для которых всегда используется полноценный пикер с поиском. */
const SEARCHABLE_DIMENSIONS = new Set<DashboardGlobalFilterConfig['dimension']>([
  'userId',
  'projectId',
  'portfolioId',
  'departmentId',
  'taskTypeId',
]);

/** Минимальное число пунктов, после которого даже статический справочник получает поиск. */
const SEARCH_THRESHOLD = 6;

interface GlobalFilterChipProps {
  config: DashboardGlobalFilterConfig;
  options: readonly GlobalFilterOption[];
  value: string | undefined;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
  onChange: (value: string | undefined) => void;
}

/**
 * Один чип глобального фильтра в шапке отчёта/дашборда (#1939):
 * - для сущностей (сотрудник, проект, портфель, подразделение, тип задачи) открывает
 *   штатный `EntityPickerPopover` (`width="inline"`, 22rem) с поиском по раскладке и
 *   однострочным `truncate` без многострочных полотен;
 * - для коротких фиксированных списков (2–6 опций) открывает компактный `Popover`
 *   в том же стиле строк `EntityPickerOption`;
 * - на мобильном экране использует штатный `MobileOptionPicker`.
 */
export function GlobalFilterChip({
  config,
  options,
  value,
  isLoading = false,
  isError = false,
  onRetry,
  onChange,
}: GlobalFilterChipProps) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Сбрасываем поисковый запрос при закрытии поповера во время рендера (канон React).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setQuery('');
  }

  const activeOption = useMemo(
    () => (value ? options.find((opt) => opt.value === value) : undefined),
    [options, value],
  );
  const searchable =
    SEARCHABLE_DIMENSIONS.has(config.dimension) || options.length > SEARCH_THRESHOLD;
  const trimmedQuery = query.trim();

  const filtered = useMemo(() => {
    if (!trimmedQuery) return options;
    return filterSmartSearch(
      options,
      trimmedQuery,
      (opt) => `${opt.code ?? ''} ${opt.label} ${opt.chipLabel ?? ''} ${opt.searchText ?? ''}`,
    );
  }, [options, trimmedQuery]);

  /** Выбор значения фильтра с автоматическим закрытием попапа. */
  function choose(nextValue: string | undefined) {
    onChange(nextValue);
    setOpen(false);
  }

  const filterLabel = config.label ?? ui.home.dashboard.filterDimensions[config.dimension];
  const chipValueLabel =
    activeOption?.chipLabel ?? activeOption?.label ?? ui.reports.filters.allValues;
  const chipTooltip = activeOption ? optionTooltip(activeOption) : undefined;

  const trigger = (
    <button
      type="button"
      title={chipTooltip}
      aria-label={`${filterLabel}: ${chipValueLabel}`}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        value
          ? 'border-primary/40 bg-primary/10 text-foreground'
          : 'border-border/80 bg-card text-foreground hover:bg-accent/60',
      )}
    >
      <Filter className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="optical-center whitespace-nowrap text-muted-foreground">{filterLabel}:</span>
      <span className="optical-center max-w-[160px] truncate font-medium">{chipValueLabel}</span>
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );

  /** Сброс чипа крестиком справа от выбранного фильтра. */
  const clearButton = value ? (
    <button
      type="button"
      aria-label={ui.home.dashboard.clearFilter}
      onClick={() => onChange(undefined)}
      className="-ml-1 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <X className="size-3" />
    </button>
  ) : null;

  /** Пункт «Все» для сброса выбранного фильтра внутри выпадающего списка. */
  const allOption = (
    <EntityPickerOption selected={!value} onSelect={() => choose(undefined)}>
      <span className="min-w-0 flex-1 truncate">{ui.reports.filters.allValues}</span>
      {!value ? (
        <Check className="size-[0.8rem] shrink-0 text-primary" strokeWidth={2} aria-hidden />
      ) : null}
    </EntityPickerOption>
  );

  if (isMobile) {
    return (
      <div className="inline-flex items-center">
        <MobileOptionPicker
          label={filterLabel}
          value={value}
          placeholder={ui.reports.filters.allValues}
          choose={onChange}
          options={options.map((opt) => ({
            id: opt.value,
            label: opt.code ? `${opt.code} — ${opt.label}` : opt.label,
            icon:
              config.dimension === 'userId' ? (
                <PersonAvatar
                  name={opt.label}
                  avatarUrl={opt.avatarUrl ?? null}
                  decorative
                  className="size-8 shrink-0"
                />
              ) : config.dimension === 'projectId' ? (
                <ProjectIdentityIcon color={opt.color ?? 'blue'} className="size-6 shrink-0" />
              ) : undefined,
            detail: opt.subtitle ?? undefined,
          }))}
        >
          {trigger}
        </MobileOptionPicker>
        {clearButton}
      </div>
    );
  }

  if (!searchable) {
    return (
      <div className="inline-flex items-center">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild aria-haspopup="listbox">
            {trigger}
          </PopoverTrigger>
          <PopoverContent
            align="start"
            collisionPadding={8}
            className="w-auto min-w-[12rem] max-w-[22rem] p-1.5"
          >
            <div role="listbox" aria-label={filterLabel} className="flex flex-col gap-0.5">
              {allOption}
              {options.map((opt) => (
                <EntityPickerOption
                  key={opt.value}
                  selected={opt.value === value}
                  onSelect={() => choose(opt.value)}
                >
                  <GlobalFilterOptionContent
                    dimension={config.dimension}
                    option={opt}
                    selected={opt.value === value}
                    hasSearchQuery={false}
                  />
                </EntityPickerOption>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        {clearButton}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center">
      <EntityPickerPopover
        open={open}
        onOpenChange={setOpen}
        width="inline"
        trigger={trigger}
        searchValue={query}
        onSearchChange={setQuery}
        searchPlaceholder={ui.common.searchPlaceholder}
        searchAriaLabel={`${ui.common.searchPlaceholder}: ${filterLabel}`}
        isLoading={isLoading && options.length === 0}
        isError={isError && options.length === 0}
        onRetry={onRetry}
        isEmpty={trimmedQuery.length > 0 && filtered.length === 0}
        emptyText={ui.filters.notFound}
      >
        {!trimmedQuery ? allOption : null}
        {filtered.map((opt) => (
          <EntityPickerOption
            key={opt.value}
            selected={opt.value === value}
            onSelect={() => choose(opt.value)}
          >
            <GlobalFilterOptionContent
              dimension={config.dimension}
              option={opt}
              selected={opt.value === value}
              hasSearchQuery={trimmedQuery.length > 0}
            />
          </EntityPickerOption>
        ))}
      </EntityPickerPopover>
      {clearButton}
    </div>
  );
}
