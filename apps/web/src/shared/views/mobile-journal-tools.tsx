import { useState, type ReactNode } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { filterValueLabel, isActiveFilter } from './list-filters.js';
import { MobileFilterSheet, type MobileFilterSheetProps } from './mobile-filter-panel.js';

type Props<T> = Omit<MobileFilterSheetProps<T>, 'open' | 'onOpenChange'> & { children?: ReactNode };

/** В корневом журнале поиск принадлежит оболочке; место над списком занимают только реальные условия. */
export function MobileJournalTools<T>({ children, ...props }: Props<T>) {
  const { toolbar, defs } = props;
  const [open, setOpen] = useState(false);
  const active = defs.filter((d) => isActiveFilter(toolbar.filters[d.id]));
  return (
    <>
      {(children || active.length > 0 || toolbar.query) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 px-3 pb-1">
          {children}
          {active.map((d) => (
            <button
              key={d.id}
              type="button"
              aria-label={`${ui.filters.reset}: ${d.label}`}
              className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 text-left text-xs text-primary"
              onClick={() => toolbar.setFilter(d.id, undefined)}
            >
              <span>
                {d.label}: {filterValueLabel(d, toolbar.filters[d.id])}
              </span>
              <X className="size-3 shrink-0" />
            </button>
          ))}
          {toolbar.query && (
            <button
              type="button"
              className="inline-flex min-h-11 items-center gap-1 text-xs text-primary"
              onClick={() => toolbar.setQuery('')}
            >
              {toolbar.query}
              <X className="size-3" />
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        data-mobile-journal-filter=""
        aria-label={ui.mobile.sheet.filtersTitle}
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="absolute bottom-3 left-3 z-20 inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card/95 px-3.5 text-[13px] font-medium text-foreground backdrop-blur-sm active:bg-accent"
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        {ui.mobile.sheet.filtersTitle}
        {active.length > 0 && (
          <span className="font-mono text-xs text-primary tabular-nums">{active.length}</span>
        )}
      </button>
      {open && <MobileFilterSheet open onOpenChange={setOpen} {...props} />}
    </>
  );
}
