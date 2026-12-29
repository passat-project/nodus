import { Search, X } from 'lucide-react';
import { lazy, Suspense, type MutableRefObject, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type {
  ApplyDefaultsConfirmOptions,
  ApplyDefaultsTarget,
  ApplyForAllDraft,
} from './apply-defaults-target.js';
import type { FilterPanelExt } from './filter-panel.js';
import type { FilterFieldDef } from './list-filters.js';
import { DesktopToolbarChips } from './list-toolbar-chips.js';
import type { ListSearchAssist } from './list-toolbar.js';
import type { MobileJournalTools as MobileJournalToolsType } from './mobile-journal-tools.js';
import type { MobileListToolbar as MobileListToolbarType } from './mobile-list-toolbar.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

/** Ленивая загрузка мобильных веток тулбара: не раздувают десктопный стартовый чанк (#1432, #1962). */
const LazyMobileJournalTools = lazy(() =>
  import('./mobile-journal-tools.js').then((m) => ({ default: m.MobileJournalTools })),
) as unknown as typeof MobileJournalToolsType;
const LazyMobileListToolbar = lazy(() =>
  import('./mobile-list-toolbar.js').then((m) => ({ default: m.MobileListToolbar })),
) as unknown as typeof MobileListToolbarType;

/** Ленивая загрузка диалога «Применить для всех» — вынесен из стартового чанка (#1319). */
const LazyApplyDefaultsForAllDialog = lazy(() =>
  import('./apply-defaults-dialog.js').then((m) => ({ default: m.ApplyDefaultsForAllDialog })),
);

/** Пропсы мобильной ветки `ListToolbar`. */
export interface ListToolbarMobileBranchProps<T> {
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
  /** Максимальная длина поискового запроса (#1970). */
  searchMaxLength?: number;
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
  applyForAllOpen: boolean;
  setApplyForAllOpen: (open: boolean) => void;
  onOpenApplyForAll: (draft?: ApplyForAllDraft) => void;
  includeColumnsActive: boolean;
  applyTarget?: ApplyDefaultsTarget;
  applyForAllBusy: boolean;
  onConfirmApplyForAll: (opts: ApplyDefaultsConfirmOptions) => void;
}

/** Мобильная ветка панели инструментов списка (журнальная или стандартная шторка). */
export function ListToolbarMobileBranch<T>(p: ListToolbarMobileBranchProps<T>) {
  const mobileApplyDialog =
    p.workspace && p.applyForAllOpen ? (
      <Suspense fallback={null}>
        <LazyApplyDefaultsForAllDialog
          open={p.applyForAllOpen}
          onOpenChange={p.setApplyForAllOpen}
          includeColumnsActive={p.includeColumnsActive}
          target={p.applyTarget}
          busy={p.applyForAllBusy}
          onConfirm={p.onConfirmApplyForAll}
        />
      </Suspense>
    ) : null;

  if (p.mobileJournal) {
    return (
      <>
        <Suspense fallback={null}>
          <LazyMobileJournalTools
            toolbar={p.toolbar}
            defs={p.defs}
            builtinPresets={p.builtinPresets}
            ext={p.ext}
            workspace={p.workspace}
            excludeFieldIds={p.excludeFieldIds}
            fieldKeyMap={p.fieldKeyMap}
            reverseKeyMap={p.reverseKeyMap}
            advancedExtSections={p.advancedExtSections}
            onExportCsv={p.onExportCsv}
            hasActiveExt={p.hasActiveExt}
            onOpenApplyForAll={p.onOpenApplyForAll}
            hiddenChips={p.hiddenChips}
            hasPanel={p.hasPanel}
            controlsTarget={p.mobileControlsTarget}
            showControls={p.mobileShowControls}
          >
            {p.mobileInlineStart}
          </LazyMobileJournalTools>
        </Suspense>
        {mobileApplyDialog}
      </>
    );
  }

  return (
    <>
      <Suspense fallback={null}>
        <LazyMobileListToolbar
          searchAssist={p.searchAssist}
          searchPlaceholder={p.searchPlaceholder}
          searchMaxLength={p.searchMaxLength}
          toolbar={p.toolbar}
          defs={p.defs}
          activeDefs={p.activeDefs}
          builtinPresets={p.builtinPresets}
          hasPanel={p.hasPanel}
          ext={p.ext}
          workspace={p.workspace}
          excludeFieldIds={p.excludeFieldIds}
          fieldKeyMap={p.fieldKeyMap}
          reverseKeyMap={p.reverseKeyMap}
          advancedExtSections={p.advancedExtSections}
          onExportCsv={p.onExportCsv}
          hasActiveExt={p.hasActiveExt}
          onOpenApplyForAll={p.onOpenApplyForAll}
          mobileInlineStart={p.mobileInlineStart}
          mobileSecondary={p.mobileSecondary}
          left={p.left}
          right={p.right}
          className={p.className}
        />
      </Suspense>
      {mobileApplyDialog}
    </>
  );
}

/** Поле поиска десктопного `ListToolbar` с активными чипами фильтров и ссылкой на расширенный конструктор. */
export function ListToolbarSearchField<T>({
  inputRef,
  fromPointer,
  panelOpen,
  setPanelOpen,
  hasPanel,
  workspace,
  builtinPresets = [],
  searchAssist,
  searchPlaceholder,
  searchMaxLength,
  toolbar,
  activeDefs,
  openAdvanced,
  keepPanelOpenOnInput = false,
  onEnterSubmit,
}: {
  inputRef: MutableRefObject<HTMLInputElement | null>;
  fromPointer: MutableRefObject<boolean>;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  hasPanel: boolean;
  workspace?: FilterWorkspaceState;
  builtinPresets?: readonly FilterPreset[];
  searchAssist?: ListSearchAssist;
  searchPlaceholder: string;
  searchMaxLength?: number;
  toolbar: ListToolbarState;
  activeDefs: FilterFieldDef<T>[];
  openAdvanced: (editViewId?: string | null) => void;
  /** Не скрывать поповер при вводе текста (когда поле поиска находится внутри самого поповера, `compactSearch`). */
  keepPanelOpenOnInput?: boolean;
  /** Закрытие компактного поповера по Enter после ввода поискового запроса. */
  onEnterSubmit?: () => void;
}) {
  return (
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
      <Search className="pointer-events-none size-[0.8rem] shrink-0 text-muted-foreground" />
      {searchAssist?.prefix}
      <DesktopToolbarChips
        toolbar={toolbar}
        activeDefs={activeDefs}
        builtinPresets={builtinPresets}
        workspace={workspace}
        compactWidth={Boolean(searchAssist)}
        openAdvanced={openAdvanced}
      />
      <input
        ref={inputRef}
        role={searchAssist ? 'combobox' : undefined}
        aria-expanded={searchAssist?.open}
        aria-controls={searchAssist?.open ? searchAssist.listId : undefined}
        aria-activedescendant={searchAssist?.open ? searchAssist.activeId : undefined}
        aria-autocomplete={searchAssist ? 'list' : undefined}
        onKeyDown={(e) => {
          searchAssist?.onKeyDown?.(e);
          if (!e.defaultPrevented && e.key === 'Enter' && onEnterSubmit) {
            onEnterSubmit();
          }
        }}
        value={toolbar.query}
        onChange={(e) => {
          const next = e.target.value;
          toolbar.setQuery(next);
          searchAssist?.onOpenChange(!!next.trim());
          // Ввод текстового запроса скрывает панель фильтров, чтобы не перекрывать выдачу (#1298);
          // в компактном поповере (`keepPanelOpenOnInput`) само поле живёт внутри панели, поэтому не закрываем.
          if (keepPanelOpenOnInput) return;
          if (searchAssist) setPanelOpen(!next.trim() && hasPanel);
          else if (next.length > 0 && panelOpen) setPanelOpen(false);
        }}
        onFocus={() => {
          if (!fromPointer.current && hasPanel && !searchAssist?.open) setPanelOpen(true);
        }}
        placeholder={searchPlaceholder}
        aria-label={searchAssist ? searchPlaceholder : ui.common.search}
        maxLength={searchMaxLength}
        className="min-w-16 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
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
          <X className="size-[0.8rem]" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
