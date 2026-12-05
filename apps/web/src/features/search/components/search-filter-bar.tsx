import type { SearchFacets as SearchFacetsValue } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { SEARCH_TYPE_ORDER, searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchFiltersPopover } from './search-filters-popover.js';
import { SearchSortPopover } from './search-sort-popover.js';

/**
 * Горизонтальная полоса круглых пилюль-фильтров под строкой поиска в духе ClickUp (#1259):
 * - пилюли 6 источников (`role="checkbox"`) с иконками и компактными фасетами;
 * - тонкий разделитель `|` + выпадающие пилюли «Фильтры» (Проект + Период) и «Сортировка»;
 * - без тяжёлого сайдбара слева и без единой обрезанной подписи (`whitespace-nowrap`).
 */
export function SearchFilterBar({ facets }: { facets: SearchFacetsValue['types'] }) {
  const types = useSearchStore((state) => state.types);
  const toggleType = useSearchStore((state) => state.toggleType);
  const hasFacets = Object.keys(facets).length > 0;

  return (
    <div
      role="toolbar"
      aria-label={ui.search.filters.panel}
      className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-border/70 px-5 pb-3"
    >
      {SEARCH_TYPE_ORDER.map((type) => {
        const Icon = searchTypeIcon(type);
        const checked = types.includes(type);
        const count = hasFacets ? (facets[type] ?? 0) : undefined;
        const empty = count === 0;
        return (
          <button
            key={type}
            type="button"
            role="checkbox"
            aria-checked={checked}
            onClick={() => toggleType(type)}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] whitespace-nowrap transition-colors',
              checked
                ? 'border-primary/45 bg-primary/12 font-medium text-primary'
                : empty
                  ? 'border-border/60 bg-transparent text-muted-foreground/55 hover:border-input hover:bg-accent/40 hover:text-foreground'
                  : 'border-border/80 bg-transparent text-muted-foreground hover:border-input hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span>{searchTypeLabel(type)}</span>
            {count !== undefined && count > 0 ? (
              <span
                className={cn(
                  'font-mono text-[11px] tabular-nums',
                  checked ? 'text-primary/80' : 'text-muted-foreground/75',
                )}
              >
                {count}
              </span>
            ) : null}
          </button>
        );
      })}

      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border/80" />

      <SearchFiltersPopover />
      <SearchSortPopover />
    </div>
  );
}
