import { FilePlus2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LetterBox, LetterListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import { DataTable } from '../../../shared/views/data-table.js';
import { FilterPanelExtSections } from '../../../shared/views/filter-panel-ext.js';
import { letterRowValue } from '../../../shared/views/list-ext/list-field-values.js';
import { useListExportAction } from '../../../shared/views/list-ext/use-list-export-action.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { usePrefetchLetter } from '../api/letters-queries.js';
import { letterListFieldOfColumn, visibleLetterColumnsOf } from '../lib/letter-journal-query.js';
import { useLettersJournalState } from '../lib/use-letters-journal-state.js';
import { LettersCounterToggles } from './letters-counter-toggles.js';
import { LettersEmpty, LettersLoadError } from './letters-empty.js';
import { LETTER_JOURNAL_COPY, LettersHeader } from './letters-header.js';
import { ManualLetterDialog } from './manual-letter-dialog.js';
import { MobileLetterCardList } from './mobile-letter-card-list.js';
import { OutgoingLetterDialog } from './outgoing/outgoing-letter-dialog.js';

const letterKey = (letter: LetterListItem) => letter.id;

/**
 * Журнал писем вкладки (#55, #435, #464, #465, #1319): «Новые», «Входящие» и
 * «Исходящие». Единое рабочее пространство фильтров (`useFilterWorkspace`),
 * серверные сортировка, группировка, итоги и выгрузка CSV.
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
  const {
    viewKey,
    builtinPresets,
    ext,
    definitions,
    defs,
    toolbar,
    fields,
    serverFilters,
    activeQuery,
    rows,
    labeler,
    groupFields,
    numericFields,
    serverSort,
    failed,
    pristine,
    canCreateOutgoing,
    countLabel,
  } = useLettersJournalState(box, isMobile);

  const openCard = useOpenCard();
  const prefetch = usePrefetchLetter();
  const [manualOpen, setManualOpen] = useState(false);
  const [outgoingOpen, setOutgoingOpen] = useState(false);
  const exportCsv = useListExportAction();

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
          workspace={toolbar}
          defs={defs}
          builtinPresets={builtinPresets}
          searchPlaceholder={ui.letters.list.searchPlaceholder}
          mobileJournal
          mobileCount={countLabel}
          mobileControlsTarget={mobileOverlayHost}
          mobileShowControls={isActiveTab}
          hasActiveExt={!isMobile && (Boolean(ext.group) || ext.totals.length > 0)}
          advancedExtSections={
            !isMobile ? (
              <FilterPanelExtSections
                state={ext}
                groupFields={groupFields}
                numericFields={numericFields}
              />
            ) : undefined
          }
          onExportCsv={
            !isMobile
              ? () =>
                  void exportCsv({
                    entity: 'letter',
                    scope: { kind: 'journal', viewKey },
                    filter: [],
                    ...(toolbar.serverFilter.filterTree
                      ? { filterTree: toolbar.serverFilter.filterTree }
                      : {}),
                    ...(toolbar.serverFilter.viewId ? { viewId: toolbar.serverFilter.viewId } : {}),
                    sort: ext.sort,
                    columns: visibleLetterColumnsOf(fields),
                    letterJournal: { box, ...serverFilters },
                  })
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
