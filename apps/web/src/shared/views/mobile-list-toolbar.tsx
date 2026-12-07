import { useState, type ReactNode } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import type { FilterPanelExt } from './filter-panel.js';
import { filterValueLabel, type FilterFieldDef } from './list-filters.js';
import { MobileFilterSheet } from './mobile-filter-panel.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

export interface MobileListToolbarProps<T> {
  /** Состояние поиска и фильтров. */
  toolbar: ListToolbarState;
  /** Реестр полей фильтра. */
  defs: FilterFieldDef<T>[];
  /** Активные видимые чипы фильтров (без скрытых `hiddenChips`). */
  activeDefs: readonly FilterFieldDef<T>[];
  /** Встроенные пресеты. */
  builtinPresets: FilterPreset[];
  /** Нужно ли показывать кнопку шторки фильтров внутри строки поиска. */
  hasPanel: boolean;
  /** Опциональное расширение фильтра. */
  ext?: FilterPanelExt;
  /** Один компактный контрол в той же строке слева от поиска (напр. «Портфели ▾», #1283). */
  mobileInlineStart?: ReactNode;
  /** Непереносимая полоса пикеров под строкой поиска (напр. «Все типы ▾» + «Все мои ▾» в Задачах). */
  mobileSecondary?: ReactNode;
  /** Фолбэк-слоты десктопа (используются, только если `mobileSecondary` не передан). */
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
}

/**
 * Единая мобильная строка инструментов списка (`< 768px`, #1283):
 * - полноценная строка поиска с текстом «Поиск» (не путается с глобальной лупой топбара)
 *   и компактной кнопкой фильтра `🎛️` ВНУТРИ поля справа (с бейджем-счётчиком);
 * - опциональный `mobileInlineStart` (1 пикер слева от поиска, напр. «Портфели» в Проектах)
 *   помещается в ту же единую строку;
 * - доп. пикеры (`mobileSecondary`, как в Задачах) и активные чипы фильтров живут в одной
 *   непереносимой горизонтальной ленте под поиском (`flex-nowrap overflow-x-auto`);
 * - панель фильтров открывается полноширинной одноколоночной шторкой `MobileFilterSheet`.
 */
export function MobileListToolbar<T>({
  toolbar,
  defs,
  activeDefs,
  builtinPresets,
  hasPanel,
  ext,
  mobileInlineStart,
  mobileSecondary,
  left,
  right,
  className,
}: MobileListToolbarProps<T>) {
  const [panelOpen, setPanelOpen] = useState(false);

  const secondaryContent =
    mobileSecondary !== undefined ? (
      mobileSecondary
    ) : !mobileInlineStart && (left || right) ? (
      <>
        {left}
        {right}
      </>
    ) : null;
  const hasSecondary = secondaryContent !== null && secondaryContent !== false;
  const showSecondRow = hasSecondary || activeDefs.length > 0;

  return (
    <div className={cn('flex shrink-0 flex-col border-b border-border bg-card', className)}>
      {/* Первая (и чаще всего единственная) строка: [опц. пикер] + [ 🔍 Поиск  ×  🎛️ ] */}
      <div className={cn('flex items-center gap-2 px-3 pt-2', showSecondRow ? 'pb-1.5' : 'pb-2')}>
        {mobileInlineStart ? <div className="max-w-[46%] shrink-0">{mobileInlineStart}</div> : null}

        <div
          className={cn(
            'flex h-10 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-input bg-background/50 pr-1 pl-3 transition-colors',
            'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
          )}
        >
          <Search className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          <input
            value={toolbar.query}
            onChange={(e) => toolbar.setQuery(e.target.value)}
            placeholder={ui.common.search}
            aria-label={ui.common.search}
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
          />
          {toolbar.query ? (
            <button
              type="button"
              data-compact-btn=""
              onClick={() => toolbar.setQuery('')}
              aria-label={ui.filters.reset}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
            >
              <X className="size-4" strokeWidth={1.75} />
            </button>
          ) : null}
          {hasPanel ? (
            <button
              type="button"
              data-compact-btn=""
              onClick={() => setPanelOpen(true)}
              aria-label={ui.mobile.sheet.filtersTitle}
              aria-expanded={panelOpen}
              className={cn(
                'relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors',
                activeDefs.length > 0
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted-foreground active:bg-accent active:text-foreground',
              )}
            >
              <SlidersHorizontal className="size-4" strokeWidth={1.75} />
              {activeDefs.length > 0 ? (
                <CountBadge
                  count={activeDefs.length}
                  tone="primary"
                  size="xs"
                  className="absolute -top-0.5 -right-0.5"
                />
              ) : null}
            </button>
          ) : null}
        </div>
      </div>

      {/* Вторая непереносимая полоса: пикеры раздела и/или съёмные чипы активных фильтров */}
      {showSecondRow ? (
        <div
          data-no-scrollbar
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto px-3 pb-2"
        >
          {hasSecondary ? secondaryContent : null}
          {activeDefs.map((def) => (
            <span
              key={def.id}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 pr-1.5 pl-2.5 text-xs whitespace-nowrap text-primary"
            >
              <span>
                {def.label}: {filterValueLabel(def, toolbar.filters[def.id])}
              </span>
              <button
                type="button"
                data-compact-btn=""
                onClick={() => toolbar.setFilter(def.id, undefined)}
                aria-label={`${ui.filters.reset}: ${def.label}`}
                className="flex size-6 items-center justify-center rounded-full active:bg-primary/20"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {hasPanel ? (
        <MobileFilterSheet
          open={panelOpen}
          onOpenChange={setPanelOpen}
          toolbar={toolbar}
          defs={defs}
          builtinPresets={builtinPresets}
          ext={ext}
        />
      ) : null}
    </div>
  );
}
