import type { SearchFacets as SearchFacetsValue } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { SEARCH_TYPE_ORDER, searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchFiltersPopover } from './search-filters-popover.js';
import { SearchSortPopover } from './search-sort-popover.js';

/**
 * Двухрядная полоса круглых пилюль-фильтров под строкой поиска в духе ClickUp (#1259, #1829, #1833):
 * - первый ряд — пилюли 8 источников (`role="checkbox"`, включая «Файлы») с иконками и
 *   компактными фасетами; при нехватке ширины переносятся на следующую строку без
 *   горизонтального скролла и обрезки;
 * - второй ряд — выпадающие пилюли «Фильтры» (Проект + Период) и «Сортировка»: всегда видны
 *   целиком, даже с бейджем активных фильтров и подписью «Сначала новые»;
 * - одинаковые `font-medium` и `border` (1px) в обычном и активном состояниях — клик по
 *   чипу меняет только цвет и никогда не сдвигает соседние кнопки (`Δx = 0px`).
 */
export function SearchFilterBar({ facets }: { facets: SearchFacetsValue['types'] }) {
  const types = useSearchStore((state) => state.types);
  const toggleType = useSearchStore((state) => state.toggleType);
  const hasFacets = Object.keys(facets).length > 0;

  return (
    <div
      role="toolbar"
      aria-label={ui.search.filters.panel}
      className="flex shrink-0 flex-col gap-1.5 overflow-x-hidden border-b border-border/70 px-4 pb-3 md:px-5"
    >
      <div className="flex flex-wrap items-center gap-1.5">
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
                'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors',
                checked
                  ? 'border-primary/45 bg-primary/12 text-primary'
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
      </div>

      {/* Отдельный второй ряд гарантирует, что «Фильтры» и «Сортировка» видны целиком (#1829). */}
      <div className="flex items-center gap-1.5">
        <SearchFiltersPopover />
        <SearchSortPopover />
      </div>
    </div>
  );
}
