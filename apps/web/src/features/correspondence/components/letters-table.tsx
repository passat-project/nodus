import { FilePlus2 } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LetterBox, LetterListItem, ViewSort } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { letterRows, useLettersInfinite } from '../../../shared/api/letters-list.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import { DataTable } from '../../../shared/views/data-table.js';
import { useLetterTableFields } from '../../../shared/views/letter-table-fields.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { useFilteredList, useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { letterRowValue } from '../../../shared/views/list-ext/list-field-values.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { splitAttributeFilter } from '../../../shared/views/list-ext/list-ext-predicates.js';
import {
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import { FilterPanelExtSections } from '../../../shared/views/filter-panel-ext.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import { useListExportAction } from '../../../shared/views/list-ext/use-list-export-action.js';
import { useGroupKeyLabeler } from '../../../shared/views/list-ext/use-list-lookups.js';
import { useLetterTypes, usePrefetchLetter } from '../api/letters-queries.js';
import { useLetterJournalFilterDefs } from '../lib/letter-journal-filters.js';
import {
  buildLetterGroupNames,
  columnIdOfServerField,
  extractServerLetterFilters,
  letterJournalPresets,
  letterListFieldOfColumn,
  visibleLetterColumnsOf,
} from '../lib/letter-journal-query.js';
import { LettersEmpty, LettersLoadError } from './letters-empty.js';
import { LettersCounterToggles } from './letters-counter-toggles.js';
import { LETTER_JOURNAL_COPY, LettersHeader } from './letters-header.js';
import { ManualLetterDialog } from './manual-letter-dialog.js';
import { MobileLetterCardList } from './mobile-letter-card-list.js';
import { OutgoingLetterDialog } from './outgoing/outgoing-letter-dialog.js';

const letterKey = (letter: LetterListItem) => letter.id;

/**
 * Журнал писем вкладки (#55, #435, #464, #465): «Новые», «Входящие» и
 * «Исходящие». Все пресеты (включая «Закрытые без регистрации» в панели
 * фильтров вкладки «Новые»), фильтры, сортировка («мои сверху», № по моменту
 * регистрации), группировка, итоги и CSV работают на сервере; выпадающего
 * списка видов над журналом нет (13.11).
 */
export function LettersTable({
  box,
  isActiveTab = true,
  mobileOverlayHost,
}: {
  box: LetterBox;
  /** Активна ли эта вкладка в мобильном `MobileTabPager` (скрывает дубли FAB/фильтров у фоновых панелей). */
  isActiveTab?: boolean;
  /** Неподвижный слой поверх `MobileTabPager`, чтобы «Фильтры» и FAB не двигались при свайпе (#1283). */
  mobileOverlayHost?: HTMLElement | null;
}) {
  const isMobile = useIsMobile();
  const copy = LETTER_JOURNAL_COPY[box];
  const viewKey = `letters.${box}`;
  const builtinPresets = useMemo(() => letterJournalPresets(box), [box]);
  const toolbar = useListToolbar(viewKey, builtinPresets);
  const ext = useListExt();
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const { data: definitions } = useCustomFieldDefinitions('letter');
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const { data: letterTypes } = useLetterTypes();
  const typeGlyphs = useMemo(
    () => new Map((letterTypes ?? []).map((t) => [t.id, { icon: t.icon, name: t.name }] as const)),
    [letterTypes],
  );
  const showClosedReason = box === 'new' && toolbar.filters.preset === 'closed_unregistered';
  const fields = useLetterTableFields({
    box,
    typeGlyphs,
    showClosedReason,
  });

  const split = useMemo(
    () => splitAttributeFilter(toolbar.filters, definitionList),
    [toolbar.filters, definitionList],
  );
  const { server: journalFilters, serverFieldIds } = useMemo(
    () => extractServerLetterFilters(toolbar.filters),
    [toolbar.filters],
  );
  const serverFilters = useMemo(
    () => ({ ...journalFilters, ...(search ? { search } : {}) }),
    [journalFilters, search],
  );
  const extParams = useMemo<ListExtParams>(
    () => ({ ...ext.params, filter: split.predicates }),
    [ext.params, split.predicates],
  );

  const activeQuery = useLettersInfinite(box, serverFilters, { ext: extParams });
  const serverRows = useMemo(() => letterRows(activeQuery.data), [activeQuery.data]);
  const defs = useLetterJournalFilterDefs(box, serverRows);
  const clientDefs = useMemo(
    () => defs.filter((def) => !split.serverFieldIds.has(def.id) && !serverFieldIds.has(def.id)),
    [defs, split.serverFieldIds, serverFieldIds],
  );
  const filter = useMemo<ActiveListFilter<LetterListItem>>(
    () => ({ defs: clientDefs, state: toolbar.filters, query: '' }),
    [clientDefs, toolbar.filters],
  );
  const rows = useFilteredList(serverRows, filter);

  const groupRowNames = useMemo(
    () => buildLetterGroupNames(serverRows, letterTypes),
    [serverRows, letterTypes],
  );
  const labeler = useGroupKeyLabeler('letter', definitions, { rowNames: groupRowNames });
  const openCard = useOpenCard();
  const prefetch = usePrefetchLetter();
  const [manualOpen, setManualOpen] = useState(false);
  const [outgoingOpen, setOutgoingOpen] = useState(false);
  const exportCsv = useListExportAction();
  const groupFields = useMemo(() => groupFieldOptions('letter', definitionList), [definitionList]);
  const numericFields = useMemo(
    () => numericFieldOptions('letter', definitionList),
    [definitionList],
  );

  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: columnIdOfServerField(ext.sort[0].field), dir: ext.sort[0].dir }
    : null;
  const hasActiveServerFilter =
    Boolean(search) || Object.keys(journalFilters).length > 0 || split.predicates.length > 0;
  const failed = activeQuery.isError && !activeQuery.data;
  const pristine = activeQuery.isSuccess && rows.length === 0 && !hasActiveServerFilter;

  const canCreateOutgoing = useMemo(
    () =>
      (letterTypes ?? []).some((item) => item.direction === 'outgoing' && item.viewer.canCreate),
    [letterTypes],
  );
  const countLabel = activeQuery.isSuccess
    ? `${rows.length}${activeQuery.hasNextPage ? '+' : ''}`
    : undefined;

  const handleHoverLetter = useCallback(
    (letter: LetterListItem) => prefetch(letter.id),
    [prefetch],
  );
  const handleOpenLetterRow = useCallback(
    (letter: LetterListItem, rowEl: HTMLElement) =>
      openCard({ kind: 'letter', id: letter.id }, rowEl.getBoundingClientRect()),
    [openCard],
  );
  const handleLetterRowMenu = useCallback(
    (letter: LetterListItem) => makeCardRowMenuItems({ kind: 'letter', id: letter.id }, openCard),
    [openCard],
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <LettersHeader count={countLabel}>
        <ListToolbar
          className={isMobile ? 'min-w-0 flex-1' : 'min-w-0 flex-1 px-0'}
          toolbar={toolbar}
          defs={defs}
          builtinPresets={builtinPresets}
          searchPlaceholder={ui.letters.list.searchPlaceholder}
          mobileJournal
          mobileCount={countLabel}
          mobileControlsTarget={mobileOverlayHost}
          mobileShowControls={isActiveTab}
          ext={
            !isMobile
              ? {
                  sections: (
                    <FilterPanelExtSections
                      state={ext}
                      groupFields={groupFields}
                      numericFields={numericFields}
                    />
                  ),
                  onExportCsv: () =>
                    void exportCsv({
                      entity: 'letter',
                      scope: { kind: 'journal' },
                      filter: split.predicates,
                      sort: ext.sort,
                      columns: visibleLetterColumnsOf(fields),
                      letterJournal: { box, ...serverFilters },
                    }),
                  removedFieldIds: [...split.removedFieldIds],
                  onReset: () => {
                    ext.reset();
                  },
                }
              : undefined
          }
          left={
            box === 'new' ? (
              <Button onClick={() => setManualOpen(true)} className="shrink-0">
                <FilePlus2 data-icon="inline-start" />
                {ui.common.create}
              </Button>
            ) : box === 'outgoing' ? (
              <Button onClick={() => setOutgoingOpen(true)} className="shrink-0">
                <FilePlus2 data-icon="inline-start" />
                {ui.letters.outgoing.createButton}
              </Button>
            ) : undefined
          }
          right={
            !isMobile ? (
              <>
                <LettersCounterToggles
                  box={box}
                  filters={toolbar.filters}
                  onSetPreset={(next) => toolbar.setFilter('preset', next)}
                />
                <ViewSettings viewKey={viewKey} defs={fields} />
              </>
            ) : undefined
          }
        />
      </LettersHeader>
      <div className="min-h-0 flex-1">
        {failed ? (
          <LettersLoadError onRetry={() => void activeQuery.refetch()} />
        ) : pristine ? (
          <LettersEmpty icon={copy.icon} title={copy.empty} hint={copy.hint} />
        ) : isMobile ? (
          <MobileLetterCardList
            box={box}
            letters={rows}
            isLoading={activeQuery.isLoading}
            hasNextPage={activeQuery.hasNextPage}
            isFetchingNextPage={activeQuery.isFetchingNextPage}
            onLoadMore={() => void activeQuery.fetchNextPage()}
            onOpenLetter={(letterId) => openCard({ kind: 'letter', id: letterId })}
            emptyTitle={ui.filters.notFound}
          />
        ) : (
          <DataTable
            viewKey={viewKey}
            selectable={false}
            defs={fields}
            rows={rows}
            rowKey={letterKey}
            isLoading={activeQuery.isLoading}
            hasNextPage={activeQuery.hasNextPage}
            isFetchingNextPage={activeQuery.isFetchingNextPage}
            onLoadMore={() => void activeQuery.fetchNextPage()}
            label={copy.label}
            emptyTitle={ui.filters.notFound}
            onHoverRow={handleHoverLetter}
            onOpenRow={handleOpenLetterRow}
            rowMenu={handleLetterRowMenu}
            ext={{
              serverSort,
              onServerSortCycle: (fieldId) =>
                ext.cycleColumnSort(fieldId, (id) => letterListFieldOfColumn(id)),
              isServerSortable: (field: { id: string }) =>
                letterListFieldOfColumn(field.id) !== null,
              groups: ext.group
                ? {
                    buckets: activeQuery.data?.pages[0]?.groups ?? [],
                    keyOf: (letter) => letterRowValue(letter, ext.group!.field, definitions),
                    labelOf: (key) => labeler(ext.group!.field, key),
                  }
                : undefined,
              totals:
                ext.totals.length > 0
                  ? {
                      values: activeQuery.data?.pages[0]?.totals ?? [],
                      defs: ext.totals,
                    }
                  : undefined,
            }}
          />
        )}
      </div>
      {(() => {
        const showFab =
          isMobile && isActiveTab && (box === 'new' || (box === 'outgoing' && canCreateOutgoing));
        if (!showFab) return null;
        const fab = (
          <MobileFab
            label={box === 'outgoing' ? ui.letters.outgoing.createButton : ui.common.create}
            onClick={() => (box === 'outgoing' ? setOutgoingOpen(true) : setManualOpen(true))}
            className="pointer-events-auto"
          />
        );
        return mobileOverlayHost ? createPortal(fab, mobileOverlayHost) : fab;
      })()}
      {box === 'new' ? (
        <ManualLetterDialog
          open={manualOpen}
          onOpenChange={setManualOpen}
          onCreated={(created) => openCard({ kind: 'letter', id: created.id })}
        />
      ) : null}
      {box === 'outgoing' && outgoingOpen ? (
        <OutgoingLetterDialog
          open={outgoingOpen}
          onOpenChange={setOutgoingOpen}
          onCreated={(created) => openCard({ kind: 'letter', id: created.id })}
        />
      ) : null}
    </div>
  );
}
