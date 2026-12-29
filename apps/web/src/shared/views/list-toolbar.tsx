/* eslint-disable nodus-internal/max-lines-warn -- единая строка инструментов журналов: поиск, поповер фильтров, расширенный фильтр и «для всех» (#1319, #1970) */
import { Suspense, lazy, useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react';
import { filtersStrings, ui } from '@nodus/contracts';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import type { AdvancedFilterDialog as AdvancedFilterDialogType } from './advanced-filter-dialog.js';
import {
  draftFromSavedView,
  PartialApplyDefaultError,
  resolveApplyDefaultsTarget,
  type ApplyDefaultsConfirmOptions,
  type ApplyForAllDraft,
} from './apply-defaults-target.js';
import { FilterPanel, type FilterPanelExt } from './filter-panel.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { isActiveFilter, type FilterFieldDef } from './list-filters.js';
import { CompactSearchTrigger, useCompactSearchSlot } from './list-toolbar-compact-search.js';
import { ListToolbarMobileBranch, ListToolbarSearchField } from './list-toolbar-parts.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';
import { WorkspaceFilterPanel } from './workspace-filter-panel.js';

const AdvancedFilterDialog = lazy(() =>
  import('./advanced-filter-dialog.js').then((m) => ({ default: m.AdvancedFilterDialog })),
) as unknown as typeof AdvancedFilterDialogType;
const ApplyDefaultsForAllDialog = lazy(() =>
  import('./apply-defaults-dialog.js').then((m) => ({ default: m.ApplyDefaultsForAllDialog })),
);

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
 * ОДНА поисковая строка (placeholder — короткий «Поиск»), которая плавно сжимается
 * в свободном слоте (`max-w-[28rem]`) без распирания шапки при открытии панели
 * фильтров, а при критичной тесноте (`< 140px`) сворачивается в безбордерный значок
 * лупы с полем поиска внутри поповера (отдельной кнопки «Фильтр» НЕТ): слева пресеты
 * (быстрое применение, «скрепка» по умолчанию), справа поля по атрибутам. Активные
 * фильтры — съёмными чипами в строке.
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
  searchMaxLength = 128,
  compactSearch = false,
  searchAssist,
  ext,
  workspace,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  columnsMode = 'columns',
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
  /** Максимальная длина поискового запроса (по умолчанию 128 — лимит серверных контрактов, #1970). */
  searchMaxLength?: number;
  /** Компактный режим поиска для узких десктопных шапок: иконка-триггер в шапке и строка поиска внутри поповера. */
  compactSearch?: boolean;
  searchAssist?: ListSearchAssist;
  /** Расширение панели #435 (группировка/итоги/виды/CSV); без него — прежняя
   *  панель, журналы без расширения не меняются. */
  ext?: FilterPanelExt;
  /** Новое серверное рабочее пространство фильтров (#1319). Когда передано, поповер
   *  переключается на `WorkspaceFilterPanel`, а Группировка/Итоги переезжают в «Расширенный фильтр». */
  workspace?: FilterWorkspaceState;
  /** Поля query-уровня, исключённые из серверного конструктора `FilterGroup`. */
  excludeFieldIds?: ReadonlySet<string>;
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
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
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
  const [applyForAllDraft, setApplyForAllDraft] = useState<ApplyForAllDraft | null>(null);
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
  const searchSlotRef = useRef<HTMLDivElement>(null);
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
  const openApplyForAll = (draft?: ApplyForAllDraft) => {
    setPanelOpen(false);
    setApplyForAllDraft(draft ?? null);
    setApplyForAllOpen(true);
  };

  const applyTarget = workspace
    ? resolveApplyDefaultsTarget({ workspace, builtinPresets, draft: applyForAllDraft })
    : undefined;
  const includeColumnsActive =
    applyTarget?.kind === 'company' || applyTarget?.kind === 'personal'
      ? applyTarget.view.includeColumns
      : applyTarget?.kind === 'draft'
        ? applyTarget.includeColumns
        : (workspace?.views.find((v) => v.id === workspace.activeViewId)?.includeColumns ?? false);

  /** Подтверждает применение текущих настроек фильтра/колонок для всей компании. */
  async function handleConfirmApplyForAll(opts: ApplyDefaultsConfirmOptions) {
    if (!workspace || applyForAllBusy) return;
    setApplyForAllBusy(true);
    try {
      await workspace.applyDefaultsForAll(opts);
      setApplyForAllOpen(false);
      // После применения из «Расширенного фильтра» закрываем его, чтобы не осталось старых editingViewId/forAll.
      if (applyForAllDraft) setAdvancedOpen(false);
      setApplyForAllDraft(null);
      toast.success(filtersStrings.applyForAll.successToast);
    } catch (err) {
      if (err instanceof PartialApplyDefaultError) {
        setApplyForAllDraft(draftFromSavedView(err.view));
        // Закрываем устаревший «Расширенный фильтр», чтобы отмена подтверждения не оставляла старый черновик.
        setAdvancedOpen(false);
      }
      toast.error(filtersStrings.applyForAll.errorToast);
    } finally {
      setApplyForAllBusy(false);
    }
  }

  const isMobile = useIsMobile();
  const slotTooNarrow = useCompactSearchSlot(
    searchSlotRef,
    isMobile || compactSearch || Boolean(searchAssist),
  );

  if (isMobile) {
    return (
      <ListToolbarMobileBranch
        mobileJournal={mobileJournal}
        toolbar={toolbar}
        defs={defs}
        activeDefs={activeDefs}
        builtinPresets={builtinPresets}
        ext={ext}
        workspace={workspace}
        excludeFieldIds={excludeFieldIds}
        fieldKeyMap={fieldKeyMap}
        reverseKeyMap={reverseKeyMap}
        advancedExtSections={advancedExtSections}
        onExportCsv={onExportCsv}
        hasActiveExt={hasActiveExt}
        hiddenChips={hiddenChips}
        hasPanel={hasPanel}
        mobileControlsTarget={mobileControlsTarget}
        mobileShowControls={mobileShowControls}
        mobileInlineStart={mobileInlineStart}
        mobileSecondary={mobileSecondary}
        searchAssist={searchAssist}
        searchPlaceholder={searchPlaceholder}
        searchMaxLength={searchMaxLength}
        left={left}
        right={right}
        className={className}
        applyForAllOpen={applyForAllOpen}
        setApplyForAllOpen={(open) => {
          setApplyForAllOpen(open);
          if (!open) setApplyForAllDraft(null);
        }}
        onOpenApplyForAll={(draft) => {
          setApplyForAllDraft(draft ?? null);
          setApplyForAllOpen(true);
        }}
        includeColumnsActive={includeColumnsActive}
        applyTarget={applyTarget}
        applyForAllBusy={applyForAllBusy}
        onConfirmApplyForAll={(opts) => void handleConfirmApplyForAll(opts)}
      />
    );
  }

  const useCompactSearch = (compactSearch || slotTooNarrow) && !searchAssist;
  /** Количество активных условий (текст поиска + фильтры) для бейджа компактной кнопки. */
  const compactActiveCount =
    (toolbar.query.trim().length > 0 ? 1 : 0) +
    activeDefs.length +
    (workspace?.hasComplexTree ? 1 : 0);

  return (
    <div className={cn('flex h-10 shrink-0 items-center gap-2 px-4', className)}>
      {left ? <div className="flex shrink-0 items-center gap-2">{left}</div> : null}
      {/* Свободный слот между `left` и `right`: строка поиска плавно сжимается до 140px, а ниже сворачивается в значок лупы. */}
      <div ref={searchSlotRef} className="flex min-w-8 flex-1 items-center">
        <Popover
          open={searchAssist?.open || ((hasPanel || useCompactSearch) && panelOpen)}
          onOpenChange={searchAssist?.open ? searchAssist.onOpenChange : setPanelOpen}
        >
          <PopoverAnchor asChild>
            {useCompactSearch ? (
              <div ref={anchorRef} className="relative shrink-0">
                <CompactSearchTrigger
                  open={panelOpen}
                  activeCount={compactActiveCount}
                  label={ui.common.search}
                  onToggle={() => setPanelOpen((prev) => !prev)}
                />
              </div>
            ) : (
              <div
                ref={anchorRef}
                className={cn(
                  'relative w-full min-w-0 transition-[max-width] duration-200',
                  searchAssist?.open
                    ? workspace
                      ? 'max-w-[min(42rem,calc(100vw-3rem))]'
                      : 'max-w-[min(36rem,calc(100vw-3rem))]'
                    : 'max-w-[28rem]',
                  searchAssist && '@container/search',
                )}
              >
                <ListToolbarSearchField
                  inputRef={inputRef}
                  fromPointer={fromPointer}
                  panelOpen={panelOpen}
                  setPanelOpen={setPanelOpen}
                  hasPanel={hasPanel}
                  workspace={workspace}
                  builtinPresets={builtinPresets}
                  searchAssist={searchAssist}
                  searchPlaceholder={searchPlaceholder}
                  searchMaxLength={searchMaxLength}
                  toolbar={toolbar}
                  activeDefs={activeDefs}
                  openAdvanced={openAdvanced}
                />
              </div>
            )}
          </PopoverAnchor>
          <PopoverContent
            align="start"
            collisionPadding={8}
            className={cn(
              'max-h-[var(--radix-popover-content-available-height)] overflow-hidden p-0',
              workspace ? 'w-[min(42rem,calc(100vw-2rem))]' : 'w-[min(36rem,calc(100vw-2rem))]',
              searchAssist?.open &&
                'w-(--radix-popover-trigger-width) min-w-[min(18rem,90vw)] overflow-y-auto',
            )}
            // В обычном режиме фокус остаётся в поисковой строке (#1298); в компактном — переносим в инпут поповера.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              if (useCompactSearch) inputRef.current?.focus();
            }}
            onCloseAutoFocus={(e) => {
              // В обычном режиме фокус остаётся на внешнем инпуте; в компактном — возвращаем его на кнопку-лупу.
              if (!useCompactSearch) e.preventDefault();
            }}
            // Клик по якорю (само поле) — НЕ «взаимодействие снаружи»
            // (защита триггера, как внутри Radix для Trigger).
            onInteractOutside={(e) => {
              if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
            }}
          >
            {useCompactSearch ? (
              <div className="border-b border-border p-2.5">
                <ListToolbarSearchField
                  inputRef={inputRef}
                  fromPointer={fromPointer}
                  panelOpen={panelOpen}
                  setPanelOpen={setPanelOpen}
                  hasPanel={hasPanel}
                  workspace={workspace}
                  builtinPresets={builtinPresets}
                  searchPlaceholder={searchPlaceholder}
                  searchMaxLength={searchMaxLength}
                  toolbar={toolbar}
                  activeDefs={activeDefs}
                  openAdvanced={openAdvanced}
                  keepPanelOpenOnInput
                  onEnterSubmit={() => setPanelOpen(false)}
                />
              </div>
            ) : null}
            {searchAssist?.open ? (
              searchAssist.panel
            ) : workspace ? (
              <WorkspaceFilterPanel
                workspace={workspace}
                defs={defs}
                builtinPresets={builtinPresets}
                hasActiveExt={hasActiveExt}
                columnsMode={columnsMode}
                onOpenAdvanced={openAdvanced}
                onOpenApplyForAll={() => openApplyForAll()}
              />
            ) : hasPanel ? (
              <FilterPanel
                toolbar={toolbar}
                defs={defs}
                builtinPresets={builtinPresets}
                ext={ext}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      </div>
      {right ? <div className="flex shrink-0 items-center gap-1">{right}</div> : null}
      {workspace && advancedOpen ? (
        <Suspense fallback={null}>
          <AdvancedFilterDialog
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            workspace={workspace}
            defs={defs}
            excludeFieldIds={excludeFieldIds}
            initialEditViewId={advancedEditViewId}
            extSections={advancedExtSections ?? ext?.sections}
            columnsMode={columnsMode}
            onExportCsv={onExportCsv ?? ext?.onExportCsv}
            onOpenApplyForAll={
              (workspace.canCreateCompanyFilter ?? workspace.canManageCompanyDefaults)
                ? openApplyForAll
                : undefined
            }
            fieldKeyMap={fieldKeyMap}
            reverseKeyMap={reverseKeyMap}
          />
        </Suspense>
      ) : null}
      {workspace && applyForAllOpen ? (
        <Suspense fallback={null}>
          <ApplyDefaultsForAllDialog
            open={applyForAllOpen}
            onOpenChange={(open) => (setApplyForAllOpen(open), !open && setApplyForAllDraft(null))}
            includeColumnsActive={includeColumnsActive}
            columnsMode={columnsMode}
            target={applyTarget}
            busy={applyForAllBusy}
            onConfirm={(opts) => void handleConfirmApplyForAll(opts)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
