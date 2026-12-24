import type { SearchFacets as SearchFacetsValue } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { SEARCH_TYPE_ORDER, searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchFiltersPopover } from './search-filters-popover.js';
import { SearchSortPopover } from './search-sort-popover.js';

/**
 * Полоса круглых пилюль-фильтров под строкой поиска в духе ClickUp (#1259, #1833):
 * - пилюли 8 источников (`role="checkbox"`) с иконками и компактными фасетами;
 * - одинаковые `font-medium` и `border` (1px) в обычном и активном состояниях — клик по
 *   чипу меняет только цвет и никогда не сдвигает соседние кнопки (`Δx = 0px`);
 * - адаптивный `flex-wrap` без горизонтального скролла и обрезки: при появлении счётчиков
 *   или сужении окна блок «Фильтры» + «Сортировка» аккуратно прижимается к правому краю.
 */
export function SearchFilterBar({ facets }: { facets: SearchFacetsValue['types'] }) {
  const types = useSearchStore((state) => state.types);
  const toggleType = useSearchStore((state) => state.toggleType);
  const hasFacets = Object.keys(facets).length > 0;

  return (
    <div
      role="toolbar"
      aria-label={ui.search.filters.panel}
      className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1.5 overflow-x-hidden border-b border-border/70 px-4 pb-3 md:px-5"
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
              // Постоянный font-medium и 1px border исключают сдвиг ряда при переключении чипа.
              'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[12px] font-medium whitespace-nowrap transition-colors',
              checked
                ? 'border-primary/45 bg-primary/12 text-primary'
                : empty
                  ? 'border-border/60 bg-transparent text-muted-foreground/55 hover:border-input hover:bg-accent/40 hover:text-foreground'
                  : 'border-border/80 bg-transparent text-muted-foreground hover:border-input hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <Icon className="size-[0.7rem] shrink-0" aria-hidden />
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

      {/* Правая группа управления («Фильтры» + «Сортировка») выравнивается по правому краю
          окна без горизонтального скролла и обрезки (#1833). */}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <SearchFiltersPopover />
        <SearchSortPopover />
      </div>
    </div>
  );
}
