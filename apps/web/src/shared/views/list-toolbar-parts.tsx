import { Search, X } from 'lucide-react';
import type { MutableRefObject, ReactNode } from 'react';
import { filtersStrings, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ApplyDefaultsForAllDialog } from './apply-defaults-dialog.js';
import type { FilterPanelExt } from './filter-panel.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import { filterValueLabel, type FilterFieldDef } from './list-filters.js';
import type { ListSearchAssist } from './list-toolbar.js';
import { MobileJournalTools } from './mobile-journal-tools.js';
import { MobileListToolbar } from './mobile-list-toolbar.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

/** Мобильная ветка панели инструментов списка (журнальная или стандартная шторка). */
export function ListToolbarMobileBranch<T>({
  mobileJournal,
  toolbar,
  defs,
  activeDefs,
  builtinPresets,
  ext,
  workspace,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  hiddenChips,
  hasPanel,
  mobileControlsTarget,
  mobileShowControls,
  mobileInlineStart,
  mobileSecondary,
  searchAssist,
  searchPlaceholder,
  left,
  right,
  className,
  applyForAllOpen,
  setApplyForAllOpen,
  includeColumnsActive,
  applyForAllBusy,
  onConfirmApplyForAll,
}: {
  mobileJournal?: boolean;
  toolbar: ListToolbarState;
  defs: FilterFieldDef<T>[];
  activeDefs: FilterFieldDef<T>[];
  builtinPresets: FilterPreset[];
  ext?: FilterPanelExt;
  workspace?: FilterWorkspaceState;
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  advancedExtSections?: ReactNode;
  onExportCsv?: () => void;
  hasActiveExt?: boolean;
  hiddenChips: readonly string[];
  hasPanel: boolean;
  mobileControlsTarget?: HTMLElement | null;
  mobileShowControls: boolean;
  mobileInlineStart?: ReactNode;
  mobileSecondary?: ReactNode;
  searchAssist?: ListSearchAssist;
  searchPlaceholder: string;
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
  applyForAllOpen: boolean;
  setApplyForAllOpen: (open: boolean) => void;
  includeColumnsActive: boolean;
  applyForAllBusy: boolean;
  onConfirmApplyForAll: (opts: {
    applyDefaultFilter: boolean;
    applyVisibleFields: boolean;
  }) => void;
}) {
  const mobileApplyDialog =
    workspace && applyForAllOpen ? (
      <ApplyDefaultsForAllDialog
        open={applyForAllOpen}
        onOpenChange={setApplyForAllOpen}
        includeColumnsActive={includeColumnsActive}
        busy={applyForAllBusy}
        onConfirm={onConfirmApplyForAll}
      />
    ) : null;

  if (mobileJournal) {
    return (
      <>
        <MobileJournalTools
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
          onOpenApplyForAll={() => setApplyForAllOpen(true)}
          hiddenChips={hiddenChips}
          hasPanel={hasPanel}
          controlsTarget={mobileControlsTarget}
          showControls={mobileShowControls}
        >
          {mobileInlineStart}
        </MobileJournalTools>
        {mobileApplyDialog}
      </>
    );
  }

  return (
    <>
      <MobileListToolbar
        searchAssist={searchAssist}
        searchPlaceholder={searchPlaceholder}
        toolbar={toolbar}
        defs={defs}
        activeDefs={activeDefs}
        builtinPresets={builtinPresets}
        hasPanel={hasPanel}
        ext={ext}
        workspace={workspace}
        excludeFieldIds={excludeFieldIds}
        fieldKeyMap={fieldKeyMap}
        reverseKeyMap={reverseKeyMap}
        advancedExtSections={advancedExtSections}
        onExportCsv={onExportCsv}
        hasActiveExt={hasActiveExt}
        onOpenApplyForAll={() => setApplyForAllOpen(true)}
        mobileInlineStart={mobileInlineStart}
        mobileSecondary={mobileSecondary}
        left={left}
        right={right}
        className={className}
      />
      {mobileApplyDialog}
    </>
  );
}

/** Поле поиска десктопного `ListToolbar` с активными чипами фильтров и ссылкой на расширенный конструктор. */
export function ListToolbarSearchField<T>({
  anchorRef,
  inputRef,
  fromPointer,
  panelOpen,
  setPanelOpen,
  hasPanel,
  workspace,
  searchAssist,
  searchPlaceholder,
  toolbar,
  activeDefs,
  openAdvanced,
}: {
  anchorRef: MutableRefObject<HTMLDivElement | null>;
  inputRef: MutableRefObject<HTMLInputElement | null>;
  fromPointer: MutableRefObject<boolean>;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  hasPanel: boolean;
  workspace?: FilterWorkspaceState;
  searchAssist?: ListSearchAssist;
  searchPlaceholder: string;
  toolbar: ListToolbarState;
  activeDefs: FilterFieldDef<T>[];
  openAdvanced: (editViewId?: string | null) => void;
}) {
  return (
    <div
      ref={anchorRef}
      className={cn(
        'relative min-w-28 shrink transition-[width] duration-200',
        panelOpen || searchAssist?.open
          ? workspace
            ? 'w-[min(42rem,calc(100vw-3rem))]'
            : 'w-[min(36rem,calc(100vw-3rem))]'
          : 'w-[28rem]',
        searchAssist && '@container/search',
      )}
    >
      <div
        onPointerDown={() => {
          fromPointer.current = true;
        }}
        onClick={() => {
          fromPointer.current = false;
          if (hasPanel && !searchAssist?.open) setPanelOpen(true);
          inputRef.current?.focus();
        }}
        className={cn(
          'flex h-8 w-full min-w-0 cursor-text items-center gap-1 rounded-lg border border-input bg-transparent pr-1 pl-2 transition-colors dark:bg-input/30',
          'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
        )}
      >
        <Search className="pointer-events-none size-3.5 shrink-0 text-muted-foreground" />
        {searchAssist?.prefix}
        <div
          className={cn(
            'flex max-w-[80%] shrink-0 items-center gap-1 overflow-hidden',
            searchAssist && 'max-w-[48%] overflow-x-auto [scrollbar-width:none]',
          )}
        >
          {workspace?.hasComplexTree ? (
            <span className="flex shrink-0 items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openAdvanced(workspace.activeViewId);
                }}
                className="text-left hover:underline"
              >
                {filtersStrings.panel.advancedFilterLink}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  workspace.applyAdvancedTree(null);
                }}
                aria-label={`${ui.filters.reset}: ${filtersStrings.panel.advancedFilterLink}`}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" strokeWidth={1.75} />
              </button>
            </span>
          ) : null}
          {activeDefs.map((def) => {
            const rawVal = toolbar.filters[def.id];
            const chipText =
              def.id === CLOSED_SLICE_FIELD_ID && rawVal === '14'
                ? filtersStrings.panel.builtinRecent14dChip
                : `${def.label}: ${filterValueLabel(def, rawVal)}`;
            return (
              <span
                key={def.id}
                className="flex shrink-0 items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground"
              >
                <span className="max-w-44 truncate" title={chipText}>
                  {chipText}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toolbar.setFilter(def.id, undefined);
                  }}
                  aria-label={`${ui.filters.reset}: ${def.label}`}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" strokeWidth={1.75} />
                </button>
              </span>
            );
          })}
        </div>
        <input
          ref={inputRef}
          role={searchAssist ? 'combobox' : undefined}
          aria-expanded={searchAssist?.open}
          aria-controls={searchAssist?.open ? searchAssist.listId : undefined}
          aria-activedescendant={searchAssist?.open ? searchAssist.activeId : undefined}
          aria-autocomplete={searchAssist ? 'list' : undefined}
          onKeyDown={searchAssist?.onKeyDown}
          value={toolbar.query}
          onChange={(e) => {
            const next = e.target.value;
            toolbar.setQuery(next);
            searchAssist?.onOpenChange(!!next.trim());
            // Ввод текстового запроса скрывает панель фильтров, чтобы не перекрывать выдачу (#1298).
            if (searchAssist) setPanelOpen(!next.trim() && hasPanel);
            else if (next.length > 0 && panelOpen) setPanelOpen(false);
          }}
          onFocus={() => {
            if (!fromPointer.current && hasPanel && !searchAssist?.open) setPanelOpen(true);
          }}
          placeholder={searchPlaceholder}
          aria-label={searchAssist ? searchPlaceholder : ui.common.search}
          className="min-w-0 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
        />
        {toolbar.query ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toolbar.setQuery('');
              searchAssist?.onOpenChange(false);
            }}
            aria-label={ui.filters.reset}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
