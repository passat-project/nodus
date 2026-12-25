import { lazy, Suspense, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, X } from 'lucide-react';
import { filtersStrings, ui } from '@nodus/contracts';

import { isActiveFilter } from './list-filters.js';
import { resolveToolbarChips } from './list-toolbar-chips.js';
import type {
  MobileFilterSheet as MobileFilterSheetType,
  MobileFilterSheetProps,
} from './mobile-filter-panel.js';

/** Ленивая загрузка мобильной шторки фильтров: не раздувает десктопный стартовый чанк (#1319). */
const LazyMobileFilterSheet = lazy(() =>
  import('./mobile-filter-panel.js').then((m) => ({ default: m.MobileFilterSheet })),
) as unknown as typeof MobileFilterSheetType;

type Props<T> = Omit<MobileFilterSheetProps<T>, 'open' | 'onOpenChange'> & {
  children?: ReactNode;
  /** Id фильтров, чьё значение уже показано отдельным контролом (например, «Портфели»). */
  hiddenChips?: readonly string[];
  /** Есть ли фильтры/пресеты для отображения кнопки «Фильтры». */
  hasPanel?: boolean;
  /** Неподвижный слой поверх `MobileTabPager` — кнопка фильтров не ездит и не мерцает при свайпе (#1283). */
  controlsTarget?: HTMLElement | null;
  /** Показывать ли кнопку «Фильтры» (false для неактивных вкладок внутри пейджера). */
  showControls?: boolean;
};

/** В корневом журнале поиск принадлежит оболочке; место над списком занимают только реальные условия. */
export function MobileJournalTools<T>({
  children,
  hiddenChips = [],
  hasPanel = true,
  controlsTarget,
  showControls = true,
  ...props
}: Props<T>) {
  const { toolbar, defs, builtinPresets, workspace } = props;
  const [open, setOpen] = useState(false);
  const active = defs.filter(
    (d) => !hiddenChips.includes(d.id) && isActiveFilter(toolbar.filters[d.id]),
  );
  const chips = resolveToolbarChips({ toolbar, activeDefs: active, builtinPresets, workspace });
  const activeCount =
    (chips.named ? 1 : 0) + (chips.complexAnonymous ? 1 : 0) + chips.conditions.length;
  const filterButton =
    hasPanel && showControls ? (
      <button
        type="button"
        data-mobile-journal-filter=""
        aria-label={ui.mobile.sheet.filtersTitle}
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="pointer-events-auto absolute bottom-3 left-3 z-30 inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-card/95 px-3.5 text-[13px] font-medium text-foreground backdrop-blur-sm active:bg-accent"
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        {ui.mobile.sheet.filtersTitle}
        {activeCount > 0 && (
          <span className="font-mono text-xs text-primary tabular-nums">{activeCount}</span>
        )}
      </button>
    ) : null;

  return (
    <>
      {(children || activeCount > 0 || toolbar.query) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 pt-2 pb-1">
          {children}
          {chips.named ? (
            <button
              type="button"
              title={chips.named.title}
              aria-label={`${ui.filters.reset}: ${chips.named.label}`}
              className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 text-left text-xs text-primary"
              onClick={() => {
                if (chips.named?.resetFieldId)
                  toolbar.setFilter(chips.named.resetFieldId, undefined);
                else if (workspace) workspace.resetAll();
                else toolbar.resetAll();
              }}
            >
              <span className="truncate">{chips.named.label}</span>
              <X className="size-3 shrink-0" />
            </button>
          ) : null}
          {chips.complexAnonymous ? (
            <button
              type="button"
              aria-label={`${ui.filters.reset}: ${filtersStrings.panel.advancedFilterLink}`}
              className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 text-left text-xs text-primary"
              onClick={() => workspace?.applyAdvancedTree(null)}
            >
              <span className="truncate">{filtersStrings.panel.advancedFilterLink}</span>
              <X className="size-3 shrink-0" />
            </button>
          ) : null}
          {chips.conditions.map((chip) => (
            <button
              key={chip.id}
              type="button"
              aria-label={`${ui.filters.reset}: ${chip.label}`}
              className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 text-left text-xs text-primary"
              onClick={() => toolbar.setFilter(chip.id, undefined)}
            >
              <span className="truncate">{chip.text}</span>
              <X className="size-3 shrink-0" />
            </button>
          ))}
          {toolbar.query && (
            <button
              type="button"
              aria-label={`${ui.filters.reset}: ${toolbar.query}`}
              className="inline-flex min-h-11 max-w-full items-center gap-1 text-xs text-primary"
              onClick={() => toolbar.setQuery('')}
            >
              <span className="truncate">{toolbar.query}</span>
              <X className="size-3 shrink-0" />
            </button>
          )}
        </div>
      )}
      {filterButton
        ? controlsTarget
          ? createPortal(filterButton, controlsTarget)
          : filterButton
        : null}
      {hasPanel && open ? (
        <Suspense fallback={null}>
          <LazyMobileFilterSheet open={open} onOpenChange={setOpen} {...props} />
        </Suspense>
      ) : null}
    </>
  );
}
