import { lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { filtersStrings, ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import type { ApplyForAllDraft } from './apply-defaults-target.js';
import type { FilterPanelExt } from './filter-panel.js';
import type { FilterFieldDef } from './list-filters.js';
import { resolveToolbarChips } from './list-toolbar-chips.js';
import type { MobileFilterSheet as MobileFilterSheetType } from './mobile-filter-panel.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';
import type { ListSearchAssist } from './list-toolbar.js';

/** Ленивая загрузка мобильной шторки фильтров: не раздувает стартовый чанк (#1319). */
const LazyMobileFilterSheet = lazy(() =>
  import('./mobile-filter-panel.js').then((m) => ({ default: m.MobileFilterSheet })),
) as unknown as typeof MobileFilterSheetType;

export interface MobileListToolbarProps<T> {
  searchAssist?: ListSearchAssist;
  searchPlaceholder?: string;
  /** Максимальная длина поискового запроса (#1970). */
  searchMaxLength?: number;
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
  /** Серверное рабочее пространство фильтров (#1319). */
  workspace?: FilterWorkspaceState;
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  advancedExtSections?: ReactNode;
  onExportCsv?: () => void;
  hasActiveExt?: boolean;
  onOpenApplyForAll?: (draft?: ApplyForAllDraft) => void;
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
  searchAssist,
  searchPlaceholder,
  searchMaxLength,
  toolbar,
  defs,
  activeDefs,
  builtinPresets,
  hasPanel,
  ext,
  workspace,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  onOpenApplyForAll,
  mobileInlineStart,
  mobileSecondary,
  left,
  right,
  className,
}: MobileListToolbarProps<T>) {
  const [panelOpen, setPanelOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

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
  const chips = resolveToolbarChips({ toolbar, activeDefs, builtinPresets, workspace });
  const activeCount =
    (chips.named ? 1 : 0) + (chips.complexAnonymous ? 1 : 0) + chips.conditions.length;
  const showSecondRow = hasSecondary || activeCount > 0;

  return (
    <div className={cn('flex shrink-0 flex-col border-b border-border bg-card', className)}>
      {/* Первая (и чаще всего единственная) строка: [опц. пикер] + [ 🔍 Поиск  ×  🎛️ ] */}
      <div className={cn('flex items-center gap-2 px-3 pt-2', showSecondRow ? 'pb-1.5' : 'pb-2')}>
        {mobileInlineStart ? <div className="max-w-[46%] shrink-0">{mobileInlineStart}</div> : null}

        <Popover open={searchAssist?.open ?? false} onOpenChange={searchAssist?.onOpenChange}>
          <PopoverAnchor asChild>
            <div
              ref={anchorRef}
              className={cn(
                'flex h-10 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-input bg-background/50 pr-1 pl-3 transition-colors',
                searchAssist && '@container/search',
                'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
              )}
            >
              <Search className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
              {searchAssist?.prefix}
              <input
                role={searchAssist ? 'combobox' : undefined}
                aria-expanded={searchAssist?.open}
                aria-controls={searchAssist?.open ? searchAssist.listId : undefined}
                aria-activedescendant={searchAssist?.activeId}
                onKeyDown={searchAssist?.onKeyDown}
                value={toolbar.query}
                onChange={(e) => {
                  toolbar.setQuery(e.target.value);
                  searchAssist?.onOpenChange(!!e.target.value.trim());
                }}
                onClick={() => {
                  if (toolbar.query.trim()) searchAssist?.onOpenChange(true);
                }}
                placeholder={searchAssist ? searchPlaceholder : ui.common.search}
                aria-label={searchAssist ? searchPlaceholder : ui.common.search}
                maxLength={searchMaxLength}
                className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
              />
              {toolbar.query ? (
                <button
                  type="button"
                  data-compact-btn=""
                  onClick={() => {
                    toolbar.setQuery('');
                    searchAssist?.onOpenChange(false);
                  }}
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
                  onClick={() => {
                    searchAssist?.onOpenChange(false);
                    setPanelOpen(true);
                  }}
                  aria-label={ui.mobile.sheet.filtersTitle}
                  aria-expanded={panelOpen}
                  className={cn(
                    'relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors',
                    activeCount > 0
                      ? 'bg-primary/15 text-primary'
                      : 'text-muted-foreground active:bg-accent active:text-foreground',
                  )}
                >
                  <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                  {activeCount > 0 ? (
                    <CountBadge
                      count={activeCount}
                      tone="primary"
                      size="xs"
                      className="absolute -top-0.5 -right-0.5"
                    />
                  ) : null}
                </button>
              ) : null}
            </div>
          </PopoverAnchor>
          {searchAssist ? (
            <PopoverContent
              mobileSheet={false}
              className="w-(--radix-popover-trigger-width) p-0"
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
              onInteractOutside={(e) => {
                if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
              }}
            >
              {searchAssist.panel}
            </PopoverContent>
          ) : null}
        </Popover>
      </div>

      {/* Вторая непереносимая полоса: пикеры раздела и/или съёмные чипы активных фильтров */}
      {showSecondRow ? (
        <div
          data-no-scrollbar
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto px-3 pb-2"
        >
          {hasSecondary ? secondaryContent : null}
          {chips.named ? (
            <span
              title={chips.named.title}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 pr-1.5 pl-2.5 text-xs whitespace-nowrap text-primary"
            >
              <span>{chips.named.label}</span>
              <button
                type="button"
                data-compact-btn=""
                onClick={() => {
                  if (chips.named?.resetFieldId)
                    toolbar.setFilter(chips.named.resetFieldId, undefined);
                  else if (workspace) workspace.resetAll();
                  else toolbar.resetAll();
                }}
                aria-label={`${ui.filters.reset}: ${chips.named.label}`}
                className="flex size-6 items-center justify-center rounded-full active:bg-primary/20"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            </span>
          ) : null}
          {chips.complexAnonymous ? (
            <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 pr-1.5 pl-2.5 text-xs whitespace-nowrap text-primary">
              <span>{filtersStrings.panel.advancedFilterLink}</span>
              <button
                type="button"
                data-compact-btn=""
                onClick={() => workspace?.applyAdvancedTree(null)}
                aria-label={`${ui.filters.reset}: ${filtersStrings.panel.advancedFilterLink}`}
                className="flex size-6 items-center justify-center rounded-full active:bg-primary/20"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            </span>
          ) : null}
          {chips.conditions.map((chip) => (
            <span
              key={chip.id}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 pr-1.5 pl-2.5 text-xs whitespace-nowrap text-primary"
            >
              <span>{chip.text}</span>
              <button
                type="button"
                data-compact-btn=""
                onClick={() => toolbar.setFilter(chip.id, undefined)}
                aria-label={`${ui.filters.reset}: ${chip.label}`}
                className="flex size-6 items-center justify-center rounded-full active:bg-primary/20"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {hasPanel && panelOpen ? (
        <Suspense fallback={null}>
          <LazyMobileFilterSheet
            open={panelOpen}
            onOpenChange={setPanelOpen}
            toolbar={toolbar}
            defs={defs}
            builtinPresets={builtinPresets}
            ext={ext}
            workspace={workspace}
            excludeFieldIds={excludeFieldIds}
            fieldKeyMap={fieldKeyMap}
            reverseKeyMap={reverseKeyMap}
            advancedExtSections={advancedExtSections}
            onExportCsv={onExportCsv}
            hasActiveExt={hasActiveExt}
            onOpenApplyForAll={onOpenApplyForAll}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
