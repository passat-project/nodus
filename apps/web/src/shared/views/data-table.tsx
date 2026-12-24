/* eslint-disable nodus-internal/max-lines-warn -- каноническая таблица списков: ext-режим #435 (сортировка сервером, группы, итоги) добавлен в единую машину, разрезание по файлам разнесло бы механику колонок */
import { memo, useMemo, useRef, useState, type ReactNode } from 'react';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import {
  ui,
  type ListGroupBucket,
  type ListTotal,
  type ListTotalValue,
  type ViewSort,
} from '@nodus/contracts';

import { DataTableHeader } from './data-table-header.js';
import { GroupHeaderRow, TotalsRow, useCollapsedGroups } from './data-table-groups.js';
import { LEADING_COL_W, RowMenu, type RowMenuItem } from './row-menu.js';
import { bucketRows } from './list-ext/list-grouping.js';
import { sortRows } from './sort-rows.js';
import { useInfiniteSentinel } from './use-infinite-sentinel.js';
import { useRowSelection, type RowSelection } from './use-row-selection.js';
import { useTableColumnLayout } from './use-table-column-layout.js';
import { useViewFields, type FieldDef, type ViewField } from './use-view-fields.js';
import { EdgeHints } from '../ui/board/board-scroller.js';
import { useBoardEdgeScroll } from '../ui/board/use-board-edge-scroll.js';
import { uiPx } from '../ui/ui-scale.js';
import { cn } from '@nodus/ui/lib/utils';

/** Колонка канонической таблицы: поле реестра + рендер ячейки. */
export interface DataTableField<T> extends FieldDef {
  render: (row: T) => ReactNode;
  /** Значение для сортировки (концепт #4): задано → заголовок кликабелен
   *  (↑/↓); на бэке id поля = имя параметра `?sort=field:dir`. */
  sortValue?: (row: T) => string | number | null;
}

interface DataTableRowProps<T> {
  row: T;
  /** Ключ строки — готовый: `rowKey(row)` вызывается один раз на рендер
   *  таблицы, а не в каждой строке (стабильный примитив для memo). */
  rowKey: string;
  isSelected: boolean;
  /** Журнал с массовыми действиями; без них выбор строк не предлагаем. */
  selectable: boolean;
  /** Можно ли выбрать конкретную строку (например, незаблокированные файлы #1238). */
  rowSelectable: boolean;
  fields: readonly ViewField<DataTableField<T>>[];
  gridTemplateColumns: string;
  onOpenRow: (row: T, rowEl: HTMLElement) => void;
  onHoverRow?: (row: T) => void;
  onToggle: (key: string) => void;
  actions?: (row: T) => ReactNode;
  rowMenu?: (row: T) => RowMenuItem[];
  rowClassName?: string;
}

/**
 * Строка журнала, отдельная и мемоизированная (A6-4, #632): таблица — одна
 * компонента, и любой её рендер (ховер, подвод курсора к краю, выбор строки)
 * перерисовывал ВСЕ строки, а их в журнале сотни. Пропсы — только данные
 * строки: функции потребителя (`onOpenRow`/`actions`/`rowMenu`) приходят
 * ссылками с его рендера и в самой таблице не меняются, `selection` больше
 * не уходит множеством в каждую строку — только свой булев флаг.
 */
function DataTableRowInner<T>({
  row,
  rowKey,
  isSelected,
  selectable,
  rowSelectable,
  fields,
  gridTemplateColumns,
  onOpenRow,
  onHoverRow,
  onToggle,
  actions,
  rowMenu,
  rowClassName,
}: DataTableRowProps<T>) {
  return (
    <div
      role="row"
      tabIndex={0}
      onClick={(e) => onOpenRow(row, e.currentTarget)}
      onPointerEnter={() => onHoverRow?.(row)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenRow(row, e.currentTarget);
        }
      }}
      className={cn(
        'group/row grid h-12 w-full cursor-pointer items-stretch gap-3 border-b border-border/60 px-4 transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_3rem] last:border-b-0 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring',
        rowClassName,
        isSelected && 'bg-accent/50',
      )}
      style={{ gridTemplateColumns }}
    >
      {/* Ведущая ячейка: чекбокс выбора (только в журналах с массовыми
      действиями) + «шашка» меню (клики не всплывают до строки — открытие
      карточки не срабатывает). */}
      <span
        role="cell"
        className="flex items-center gap-1"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Гасим только активацию строки; Esc и прочие клавиши должны
          // всплывать — иначе карточка не закрывается из ведущей ячейки.
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
      >
        {selectable ? (
          rowSelectable ? (
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggle(rowKey)}
              aria-label={ui.common.selectRow}
            />
          ) : (
            <span aria-hidden className="inline-block w-4 shrink-0" />
          )
        ) : null}
        <RowMenu items={rowMenu?.(row) ?? []} />
      </span>
      {fields.map((field) => (
        <span
          key={field.id}
          role="cell"
          data-cell-field={field.id}
          className={cn(
            'flex min-w-0 items-center gap-2 overflow-hidden',
            field.align === 'center' && 'justify-center',
            field.align === 'end' && 'justify-end',
          )}
        >
          {field.render(row)}
        </span>
      ))}
      {actions ? (
        <span
          role="cell"
          className="flex items-center"
          data-actions-cell=""
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {actions(row)}
        </span>
      ) : null}
    </div>
  );
}

/** memo с сохранением дженерика: строка перерисовывается только когда
 *  меняются ЕЁ данные или её собственный флаг выбора. */
const DataTableRow = memo(DataTableRowInner) as typeof DataTableRowInner;

/** Расширение сервером (#435): сортировка/группировка/итоги приходят из
 *  ListResult — таблица только рендерит их, не пересчитывая на клиенте. */
export interface DataTableExt<T> {
  /** Серверная сортировка активна (колонка id + направление): клики хедера
   *  уходят в onServerSortCycle, клиентская сортировка не применяется. */
  serverSort?: ViewSort | null;
  onServerSortCycle?: (fieldId: string) => void;
  /** Колонка сортируется сервером (заголовок кликабелен, стрелка та же). */
  isServerSortable?: (field: { id: string }) => boolean;
  /** Группы сервера + ключ/подпись строки. */
  groups?: {
    buckets: readonly ListGroupBucket[];
    keyOf: (row: T) => string | number | null;
    labelOf: (key: string | number | null) => string;
  };
  /** Итоги сервера по всей видимой выборке (строка внизу таблицы). */
  totals?: { values: readonly ListTotalValue[]; defs: readonly ListTotal[] };
}

/**
 * Таблица-канон (модель AG Grid/Битрикса, references/views-customization.md) —
 * общая машина всех журналов/списков портала (потребители: журнал писем,
 * список проектов, задачи проекта, сотрудники):
 * — ВСЕ колонки — px-треки (fr запрещён: резиновая колонка компенсирует
 *   дельту ресайза — ручка отрывается от курсора, gotchas), но ширины
 *   СЧИТАЮТСЯ по содержимому и рабочей зоне (#937, `use-fitted-columns`):
 *   скрыл колонку — оставшиеся подстроились под свой текст и заняли ширину
 *   зоны; колонки, которым ширину задали ручкой/двойным кликом, не трогаются;
 * — единый «лист» `w-max min-w-full` внутри скролл-контейнера: его ширина =
 *   max(сумма колонок, окно); шапка, группы, строки и итоги — `w-full` от
 *   листа (свой `w-max min-w-full` на flex-строках дал бы ширину окна и
 *   обрыв при горизонтальной прокрутке). Переполнение — горизонтальный скролл;
 * — ресайз ручкой на грани хедера (min под контент, max для ручной правки —
 *   VIEW_FIELD_MAX_WIDTH, авто-раскладка ограничена `maxWidth` реестра,
 *   1:1 за курсором без сдвига соседних колонок), dblclick — Excel-автоподбор
 *   по контенту и заголовку (`useTableColumnLayout` → `measureColumnContent`,
 *   батч `width: max-content`);
 * — видимость/ширина колонок — шестерёнка ViewSettings того же viewKey,
 *   пресет переживает reload (nodus-views-v1);
 * — ПОРЯДОК колонок — dnd за заголовок (живой черновик: колонка едет целиком,
 *   коммит на drop), СОРТИРОВКА — клик по заголовку ↑/↓ (одна колонка,
 *   стабильная: тай-брейк по rowKey); обе — в пресет вида (концепт #4);
 *   в ext-режиме (#435) сортировку считает сервер по любой колонке —
 *   `DataTableExt.serverSort` (стрелка и цикл та же грамматика);
 * — ГРУППИРОВКА и ИТОГИ (#435): группы и суммы приходят с ответом (ListResult),
 *   заголовки групп со счётчиком сворачиваются шевроном, итоги — тихой строкой
 *   внизу; клиент ничего не пересчитывает;
 * — строка — role=button + Enter/Space (вложенных кнопок в кнопке нет:
 *   ячейка действий — span со stopPropagation);
 * — ВЕДУЩАЯ колонка (вердикт владельца 15.09.2026, модель Битрикс24):
 *   чекбокс множественного выбора (хедер — «выбрать все» с indeterminate,
 *   выбранная строка — тон accent) + «шашка» контекстного меню строки
 *   (только реальные действия); не ресайзится и не прячется шестерёнкой;
 * — опциональная бесконечная подгрузка sentinel-ом (IntersectionObserver,
 *   root — скролл-контейнер таблицы).
 */
export function DataTable<T>({
  viewKey,
  defs,
  rows,
  rowKey,
  onOpenRow,
  onHoverRow,
  isLoading = false,
  isError = false,
  onRetry,
  hasNextPage = false,
  isFetchingNextPage = false,
  onLoadMore,
  actions,
  rowMenu,
  getRowClassName,
  emptyTitle = ui.common.empty,
  emptyDescription,
  label,
  selectable = true,
  isRowSelectable,
  selection: externalSelection,
  ext,
}: {
  viewKey: string;
  defs: DataTableField<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Клик/Enter по строке: фича прокидывает rect источника в lastSource
   *  (shared-element раскрытие слайдера) и навигирует. */
  onOpenRow: (row: T, rowEl: HTMLElement) => void;
  onHoverRow?: (row: T) => void;
  isLoading?: boolean;
  /** Ошибка загрузки: пустой список не должен выглядеть как «ничего нет». */
  isError?: boolean;
  onRetry?: () => void;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
  /** Ячейка действий строки (доп. auto-колонка; клики не всплывают до строки). */
  actions?: (row: T) => ReactNode;
  /** Пункты контекстного меню строки («шашка» в ведущей ячейке). */
  rowMenu?: (row: T) => RowMenuItem[];
  /** Дополнительные CSS-классы для отдельной строки (например, закреплённая строка). */
  getRowClassName?: (row: T) => string | undefined;
  emptyTitle?: string;
  /** Пояснение под заголовком пустого состояния (опционально, #469). */
  emptyDescription?: string;
  /** Доступное имя таблицы — название списка. Без него имя — `emptyTitle`
   *  (у отфильтрованного списка «Ничего не найдено» звучало бы названием). */
  label?: string;
  /** Журнал с массовыми действиями: чекбоксы строк и «выбрать все».
   *  `false` — массовых операций нет, выбор не предлагаем (иначе интерфейс
   *  обещает действие, которого нет, #962). */
  selectable?: boolean;
  /** Построчный запрет выбора (например, защищённые официальные письма #1238):
   *  чекбокс скрыт ровным спейсером, «выбрать все» пропускает такие строки. */
  isRowSelectable?: (row: T) => boolean;
  /** Внешнее управление выбором (островок массовых действий модуля): если не
   *  передан — таблица держит выбор сама. Один механизм во всех реестрах. */
  selection?: RowSelection;
  /** Расширение #435 (серверная сортировка/группировка/итоги). */
  ext?: DataTableExt<T>;
}) {
  const { visibleFields, sort, setWidth, cycleSort, commitOrder, widthSet } = useViewFields(
    viewKey,
    defs,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const isTableMounted = !isLoading && !isError && rows.length > 0;
  const edge = useBoardEdgeScroll(containerRef, {
    pan: false,
    mounted: isTableMounted,
  });
  const collapsedGroups = useCollapsedGroups();

  // Сортировка строк (клиентская, концепт #4; ?sort= на бэке — отдельный
  // issue): стабильная, null — в конец (sort-rows). В ext-режиме порядок
  // держит сервер — клиент не пересортировывает страницу (стрелка и клики
  // хедера переключены на serverSort/onServerSortCycle).
  const serverSorted = ext?.serverSort !== undefined;
  const sortedRows = useMemo(
    () => (serverSorted ? rows : sortRows(rows, sort, defs, rowKey)),
    [serverSorted, rows, sort, defs, rowKey],
  );

  const rowKeys = useMemo(
    () =>
      (isRowSelectable ? sortedRows.filter((row) => isRowSelectable(row)) : sortedRows).map(rowKey),
    [sortedRows, rowKey, isRowSelectable],
  );
  const internalSelection = useRowSelection(rowKeys);
  const { selected, toggle, toggleAll, headerChecked } = externalSelection ?? internalSelection;

  // Бесконечная подгрузка страниц: sentinel у дна контейнера (shared-хук).
  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
    mounted: isTableMounted,
  });

  // Единая раскладка, ручной ресайз без сдвига соседей и Excel-автоподбор (#937, #1490).
  const { layoutFields, onResizeStart, onResize, onResizeEnd, onAutoFit } = useTableColumnLayout({
    containerRef,
    fields: visibleFields,
    widthSet,
    setWidth,
    fixedTracksPx: LEADING_COL_W,
    fixedTracksCount: 1,
    hasActions: actions !== undefined,
    hasRows: !isLoading && !isError && sortedRows.length > 0,
    viewKey,
  });

  const gridTemplateColumns = useMemo(() => {
    const tracks = [`${LEADING_COL_W}px`, ...layoutFields.map((f) => `${f.width ?? uiPx(120)}px`)];
    if (actions) tracks.push('auto');
    return tracks.join(' ');
  }, [layoutFields, actions]);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center">
        <Empty>
          <EmptyTitle>{ui.customFields.block.loadError}</EmptyTitle>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="text-xs font-medium text-info underline-offset-2 hover:underline"
            >
              {ui.customFields.block.retry}
            </button>
          ) : null}
        </Empty>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <Empty>
          <EmptyTitle>{emptyTitle}</EmptyTitle>
          {emptyDescription ? <EmptyDescription>{emptyDescription}</EmptyDescription> : null}
        </Empty>
      </div>
    );
  }

  const groups = ext?.groups
    ? bucketRows(sortedRows, ext.groups.buckets, ext.groups.keyOf)
    : undefined;

  const renderRow = (row: T) => {
    const key = rowKey(row);
    return (
      <DataTableRow
        key={key}
        row={row}
        rowKey={key}
        isSelected={selected.has(key)}
        selectable={selectable}
        rowSelectable={isRowSelectable ? isRowSelectable(row) : true}
        fields={layoutFields}
        gridTemplateColumns={gridTemplateColumns}
        onOpenRow={onOpenRow}
        onHoverRow={onHoverRow}
        onToggle={toggle}
        actions={actions}
        rowMenu={rowMenu}
        rowClassName={getRowClassName?.(row)}
      />
    );
  };

  return (
    // Семантика таблицы (аудит #45: div-grid без ролей; aria-sort жил на
    // span-кнопке — невалидно). Роли: table/row/columnheader(в хедере)/cell.
    // Широкая таблица листается подводом курсора к краю — та же механика,
    // что у канбана (индикаторы — соседи скролл-контейнера).
    <div
      className="relative h-full"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div
        ref={containerRef}
        role="table"
        aria-label={label ?? emptyTitle}
        className="h-full overflow-auto"
        {...edge.handlers}
      >
        {/* Внутренний «лист»: единственный носитель `w-max min-w-full` — ширина
            = max(ширина колонок, окно). Дочерние строки (grid и flex) получают
            `w-full` и не считают ширину сами; свой `min-w-full` на flex-строке
            = 100% окна (обрыв фона/границы итогов при прокрутке вправо). */}
        <div data-table-sheet="" role="presentation" className="w-max min-w-full">
          <DataTableHeader
            inSheet
            fields={layoutFields}
            sort={serverSorted ? (ext?.serverSort ?? undefined) : sort}
            headerChecked={headerChecked}
            hasActions={actions !== undefined}
            showSelection={selectable}
            style={{ gridTemplateColumns }}
            onToggleAll={toggleAll}
            onResizeStart={onResizeStart}
            onResize={onResize}
            onResizeEnd={onResizeEnd}
            onAutoFit={onAutoFit}
            onCycleSort={
              serverSorted
                ? (fieldId) => {
                    if (ext?.onServerSortCycle) ext.onServerSortCycle(fieldId);
                  }
                : cycleSort
            }
            isSortable={
              serverSorted
                ? (field: { id: string }) =>
                    ext?.isServerSortable ? ext.isServerSortable(field) : false
                : undefined
            }
            onReorder={commitOrder}
          />
          {groups
            ? groups.map((group) => {
                const isCollapsed = collapsedGroups.isCollapsed(group.key);
                const fieldLabels = Object.fromEntries(defs.map((def) => [def.id, def.label]));
                return (
                  <section key={group.key === null ? '\u0000' : `${typeof group.key}:${group.key}`}>
                    <GroupHeaderRow
                      label={
                        group.key === null
                          ? ext!.groups!.labelOf(null) || ui.lists.panel.groupWithoutValue
                          : ext!.groups!.labelOf(group.key)
                      }
                      group={group.bucket}
                      totalsDefs={ext?.totals?.defs ?? []}
                      fieldLabels={fieldLabels}
                      collapsed={isCollapsed}
                      onToggle={() => collapsedGroups.toggle(group.key)}
                    />
                    {isCollapsed ? null : group.rows.map(renderRow)}
                  </section>
                );
              })
            : sortedRows.map(renderRow)}
          {hasNextPage ? (
            <div ref={sentinelRef} className="flex justify-center py-3">
              {isFetchingNextPage ? <Skeleton className="h-8 w-48" /> : <span className="h-1" />}
            </div>
          ) : null}
          {ext?.totals ? (
            <TotalsRow
              totals={ext.totals.values}
              totalsDefs={ext.totals.defs}
              fieldLabels={Object.fromEntries(defs.map((def) => [def.id, def.label]))}
            />
          ) : null}
        </div>
      </div>
      <EdgeHints room={edge.room} hot={edge.hot} show={hovered} />
    </div>
  );
}
