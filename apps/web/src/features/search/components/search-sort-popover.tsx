import { useState } from 'react';
import { ArrowUpDown, Check } from 'lucide-react';
import type { SearchSort } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { useSearchStore } from '../model/search-store.js';

const SORT_OPTIONS: readonly [SearchSort, string][] = [
  ['relevance', ui.search.filters.relevance],
  ['newest', ui.search.filters.newest],
];

/**
 * Компактная пилюля и поповер сортировки выдачи («По совпадению» / «Сначала новые») (#1259):
 * без обрезки подписей, при выборе «Сначала новые» показывает выбранный порядок прямо на пилюле.
 */
export function SearchSortPopover() {
  const sort = useSearchStore((state) => state.sort);
  const setSort = useSearchStore((state) => state.setSort);
  const [open, setOpen] = useState(false);

  const isCustom = sort !== 'relevance';
  const triggerLabel = isCustom ? ui.search.filters.newest : ui.search.filters.sort;

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) focusComposerWhenFree('search:portal');
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="search-sort-trigger"
          aria-expanded={open}
          className={cn(
            'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors',
            isCustom || open
              ? 'border-primary/45 bg-primary/10 text-primary'
              : 'border-border/80 bg-transparent text-muted-foreground hover:border-input hover:bg-accent/50 hover:text-foreground',
          )}
        >
          <ArrowUpDown className="size-3.5 shrink-0" aria-hidden />
          <span>{triggerLabel}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-[210px] rounded-[14px] p-1.5">
        <div className="flex flex-col gap-0.5">
          {SORT_OPTIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setSort(value);
                handleOpenChange(false);
              }}
              className={cn(
                'flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[13px] whitespace-nowrap transition-colors hover:bg-accent',
                sort === value && 'bg-accent/70 font-medium text-foreground',
              )}
            >
              <span className="flex-1">{label}</span>
              {sort === value ? <Check className="size-3.5 text-primary" /> : null}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
