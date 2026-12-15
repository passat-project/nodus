import { Search, X } from 'lucide-react';
import { useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react';
import { filtersStrings, ui } from '@nodus/contracts';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { AdvancedFilterDialog } from './advanced-filter-dialog.js';
import { ApplyDefaultsForAllDialog } from './apply-defaults-dialog.js';
import { FilterPanel, type FilterPanelExt } from './filter-panel.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { filterValueLabel, isActiveFilter, type FilterFieldDef } from './list-filters.js';
import { MobileListToolbar } from './mobile-list-toolbar.js';
import { MobileJournalTools } from './mobile-journal-tools.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';
import { WorkspaceFilterPanel } from './workspace-filter-panel.js';

/** При вводе подсказки сменяют панель фильтров, сохраняя фокус в том же поле. */
export interface ListSearchAssist {
  prefix?: ReactNode;
  panel: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onKeyDown: KeyboardEventHandler<HTMLInputElement>;
  listId: string;
  activeId?: string;
}

/**
 * Тихая сводка состояния списка в правом слоте строки инструментов
 * («Включено: 3 из 7», «Все типы · 9»; ревизия UI v3, #857): данные —
 * приглушённым текстом с табличными цифрами, без плашек; массовые команды
 * списков без выделения строк стоят рядом с ней тихими ghost-кнопками.
 * Кегль — метки 13px (`text-xs`), а не тело 15px: сводка — служебная строка
 * рядом с действиями и не должна спорить с текстом поиска (раньше была
 * крупнее заголовков колонок).
 */
export function ListToolbarSummary({ children }: { children: ReactNode }) {
  // В тесной зоне (контейнер `@container` — обёртка списка, уже 620px) сводка
  // уходит: главная кнопка, поиск и шестерёнка вида важнее, а сводку не
  // выталкивала шестерёнку за край рамы на 1280 с развёрнутым меню.
  return (
    <span className="shrink-0 text-xs text-muted-foreground tabular-nums @max-[620px]:hidden">
      {children}
    </span>
  );
}

/**
 * Строка инструментов списка — ЕДИНЫЙ стандарт всех журналов и вкладок-списков
 * («модули не отличаются», вердикт владельца 2026-09-11). Модель Битрикс24:
 * ОДНА поисковая строка (placeholder — короткий «Поиск»), при фокусе она
 * РАСШИРЯЕТСЯ и из неё выезжает панель фильтра (отдельной кнопки «Фильтр»
 * НЕТ): слева пресеты (быстрое применение, «скрепка» по умолчанию), справа
 * поля по атрибутам. Активные фильтры — съёмными чипами в строке.
 * ЗАКОН КНОПКИ СОЗДАНИЯ (вердикт владельца 15.09.2026): кнопка создания
 * сущности модуля — ПЕРВЫЙ элемент строки инструментов, СЛЕВА от поисковой
 * строки (слот `left`), во ВСЕХ модулях одинаково — И ВО ВКЛАДКАХ-СПИСКАХ
 * карточек (та же строка инструментов); label — всегда «Создать»
 * (ui.common.create, БЕЗ уточнения сущности — кнопка не раздувается по
 * ширине), высота = высоте поисковой строки (h-8, Button size default);
 * в виде без поиска — сразу после заголовка (та же левая позиция).
 * Слот `right` — счётчики/шестерёнка полей.
 * Глобальный «Умный поиск» портала — лупа в топбаре, не конкурирует.
 */
export function ListToolbar<T>({
  toolbar,
  defs,
  builtinPresets = [],
  left,
  right,
  className,
  hiddenChips = [],
  searchPlaceholder = ui.common.searchPlaceholder,
  searchAssist,
  ext,
  workspace,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  mobileInlineStart,
  mobileSecondary,
  mobileJournal,
  mobileControlsTarget,
  mobileShowControls = true,
}: {
  toolbar: ListToolbarState;
  defs: FilterFieldDef<T>[];
  builtinPresets?: FilterPreset[];
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
  /** Id фильтров, чьё значение показывает другой контрол (напр. «Портфели»
   *  на своей кнопке) — чип в поиске такому фильтру не нужен. */
  hiddenChips?: readonly string[];
  /** Подсказка поиска — по полям серверного поиска сущности (I15: строка из i18n). */
  searchPlaceholder?: string;
  searchAssist?: ListSearchAssist;
  /** Расширение панели #435 (группировка/итоги/виды/CSV); без него — прежняя
   *  панель, журналы без расширения не меняются. */
  ext?: FilterPanelExt;
  /** Новое серверное рабочее пространство фильтров (#1319). Когда передано, поповер
   *  переключается на `WorkspaceFilterPanel`, а Группировка/Итоги переезжают в «Расширенный фильтр». */
  workspace?: FilterWorkspaceState;
  /** Маппинг UI-ключей полей в ключи `FilterSqlSpec` для «Расширенного фильтра». */
  fieldKeyMap?: Readonly<Record<string, string>>;
  /** Обратный маппинг ключей `FilterSqlSpec` в UI-ключи. */
  reverseKeyMap?: Readonly<Record<string, string>>;
  /** Секции Группировки и Итогов, отображаемые внутри окна «Расширенный фильтр». */
  advancedExtSections?: ReactNode;
  /** Колбэк «Выгрузить CSV» в футере «Расширенного фильтра». */
  onExportCsv?: () => void;
  /** Активна ли сейчас группировка или итоги (для баннера в поповере). */
  hasActiveExt?: boolean;
  /** Один компактный пикер в той же строке слева от поиска на мобильном (напр. «Портфели», #1283). */
  mobileInlineStart?: ReactNode;
  mobileJournal?: boolean;
  /** Компактная однострочная полоса пикеров под поиском на мобильном (`null` — без пикеров, #1283). */
  mobileSecondary?: ReactNode;
  /** Тихий счётчик (зарезервирован для обратной совместимости пропов). */
  mobileCount?: ReactNode;
  /** Портал-контейнер для кнопки фильтров поверх свайп-пейджера (#1283). */
  mobileControlsTarget?: HTMLElement | null;
  /** Показывать ли кнопку фильтров (false у неактивной вкладки пейджера). */
  mobileShowControls?: boolean;
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedEditViewId, setAdvancedEditViewId] = useState<string | null>(null);
  const [applyForAllOpen, setApplyForAllOpen] = useState(false);
  const [applyForAllBusy, setApplyForAllBusy] = useState(false);
  // Gotcha (docs/gotchas/frontend.md «Radix Popover из фокуса»): открывать панель
  // НА onFocus нельзя — focus приходит на mousedown, слой DismissableLayer
  // монтируется между pointerdown и click, и завершающий click той же
  // мыши дисмиссит панель как «взаимодействие снаружи» (вспышка+закрытие).
  // Канон: мышь — открывает onClick (слой монтируется ПОСЛЕ события),
  // клавиатура (Tab/программный focus) — onFocus без указательного флага.
  const fromPointer = useRef(false);
  // Зеркальный симметричный случай: панель уже открыта, повторный клик по
  // якорю — pointerdown-outside дисмиссит её, а запланированный дисмисс
  // добивает ПОСЛЕ нашего onClick (инверсия бэтчинга). Лечение канонично —
  // onInteractOutside + preventDefault для целей внутри якоря (как Radix
  // сам делает для триггера).
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeDefs = defs.filter(
    (d) => !hiddenChips.includes(d.id) && isActiveFilter(toolbar.filters[d.id]),
  );
  // Панель фильтра открывается, только когда фильтровать есть чем: у списка
  // без полей и пресетов (справочник контрагентов — поиск и архивные
  // серверные, #460) пустая панель была бы мусором под строкой поиска.
  // #435: расширение (группировка/итоги/виды/CSV) — тоже причина панели.
  const hasPanel =
    workspace !== undefined ||
    defs.some((d) => !d.hidden) ||
    builtinPresets.length > 0 ||
    toolbar.presets.length > 0 ||
    ext !== undefined;

  const openAdvanced = (editViewId?: string | null) => {
    setPanelOpen(false);
    setAdvancedEditViewId(editViewId ?? null);
    setAdvancedOpen(true);
  };

  const activeSavedView = workspace?.views.find((v) => v.id === workspace.activeViewId);

  async function handleConfirmApplyForAll(opts: {
    applyDefaultFilter: boolean;
    applyVisibleFields: boolean;
  }) {
    if (!workspace || applyForAllBusy) return;
    setApplyForAllBusy(true);
    try {
      await workspace.applyDefaultsForAll(opts);
      setApplyForAllOpen(false);
      toast.success(filtersStrings.applyForAll.successToast);
    } catch {
      toast.error(filtersStrings.applyForAll.errorToast);
    } finally {
      setApplyForAllBusy(false);
    }
  }

  const isMobile = useIsMobile();

  if (isMobile) {
    const mobileApplyDialog = workspace ? (
      <ApplyDefaultsForAllDialog
        open={applyForAllOpen}
        onOpenChange={setApplyForAllOpen}
        includeColumnsActive={activeSavedView?.includeColumns ?? false}
        busy={applyForAllBusy}
        onConfirm={(opts) => void handleConfirmApplyForAll(opts)}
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

  return (
    <div className={cn('flex h-10 shrink-0 items-center gap-2 px-4', className)}>
      {left}
      <Popover
        open={searchAssist?.open || (hasPanel && panelOpen)}
        onOpenChange={searchAssist?.open ? searchAssist.onOpenChange : setPanelOpen}
      >
        <PopoverAnchor asChild>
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
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className={cn(
            'max-h-[var(--radix-popover-content-available-height)] overflow-hidden p-0',
            workspace ? 'w-[min(42rem,calc(100vw-2rem))]' : 'w-[min(36rem,calc(100vw-2rem))]',
            searchAssist?.open &&
              'w-(--radix-popover-trigger-width) min-w-[min(18rem,90vw)] overflow-y-auto',
          )}
          // Фокус остаётся в поисковой строке и при открытии, и при автоскрытии на ввод (#1298).
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // Клик по якорю (само поле) — НЕ «взаимодействие снаружи»
          // (защита триггера, как внутри Radix для Trigger).
          onInteractOutside={(e) => {
            if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
        >
          {searchAssist?.open ? (
            searchAssist.panel
          ) : workspace ? (
            <WorkspaceFilterPanel
              workspace={workspace}
              defs={defs}
              builtinPresets={builtinPresets}
              hasActiveExt={hasActiveExt}
              onOpenAdvanced={openAdvanced}
              onOpenApplyForAll={() => {
                setPanelOpen(false);
                setApplyForAllOpen(true);
              }}
            />
          ) : (
            <FilterPanel toolbar={toolbar} defs={defs} builtinPresets={builtinPresets} ext={ext} />
          )}
        </PopoverContent>
      </Popover>
      {right ? <div className="ml-auto flex shrink-0 items-center gap-1">{right}</div> : null}
      {workspace ? (
        <>
          <AdvancedFilterDialog
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            workspace={workspace}
            defs={defs}
            initialEditViewId={advancedEditViewId}
            extSections={advancedExtSections ?? ext?.sections}
            onExportCsv={onExportCsv ?? ext?.onExportCsv}
            onOpenApplyForAll={
              workspace.canManageCompanyDefaults
                ? () => {
                    setApplyForAllOpen(true);
                  }
                : undefined
            }
            fieldKeyMap={fieldKeyMap}
            reverseKeyMap={reverseKeyMap}
          />
          <ApplyDefaultsForAllDialog
            open={applyForAllOpen}
            onOpenChange={setApplyForAllOpen}
            includeColumnsActive={activeSavedView?.includeColumns ?? false}
            busy={applyForAllBusy}
            onConfirm={(opts) => void handleConfirmApplyForAll(opts)}
          />
        </>
      ) : null}
    </div>
  );
}
