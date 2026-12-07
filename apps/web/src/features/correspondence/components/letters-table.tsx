import { FilePlus2, Inbox, MailCheck, Send } from 'lucide-react';
import { useMemo, useState } from 'react';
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
import { LettersHeader, NewBoxModeToggle } from './letters-header.js';
import { ManualLetterDialog } from './manual-letter-dialog.js';
import { MobileLetterCardList } from './mobile-letter-card-list.js';
import { OutgoingLetterDialog } from './outgoing/outgoing-letter-dialog.js';

const journal = {
  new: {
    label: ui.letters.tabs.new,
    icon: MailCheck,
    empty: ui.letters.list.newEmpty,
    hint: ui.letters.list.newEmptyHint,
  },
  incoming: {
    label: ui.letters.tabs.incoming,
    icon: Inbox,
    empty: ui.letters.list.incomingEmpty,
    hint: ui.letters.list.incomingEmptyHint,
  },
  outgoing: {
    label: ui.letters.tabs.outgoing,
    icon: Send,
    empty: ui.letters.list.outgoingEmpty,
    hint: ui.letters.list.outgoingEmptyHint,
  },
} as const;

const letterKey = (letter: LetterListItem) => letter.id;

/**
 * Журнал писем вкладки (#55, #435, #464, #465): «Новые» (с переключением на
 * «Закрытые без регистрации»), «Входящие» и «Исходящие». Все пресеты, фильтры,
 * сортировка («мои сверху», № по моменту регистрации), группировка, итоги и
 * CSV работают на сервере; выпадающего списка видов над журналом нет (13.11).
 */
export function LettersTable({ box }: { box: LetterBox }) {
  const isMobile = useIsMobile();
  const copy = journal[box];
  const [closedUnregistered, setClosedUnregistered] = useState(false);
  const viewKey = box === 'new' && closedUnregistered ? 'letters.new.closed' : `letters.${box}`;
  const builtinPresets = useMemo(() => letterJournalPresets(box), [box]);
  const toolbar = useListToolbar(viewKey, builtinPresets);
  const ext = useListExt();
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const { data: definitions } = useCustomFieldDefinitions('letter');
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const { data: letterTypes } = useLetterTypes();
  const typeGlyphs = useMemo(
    () =>
      new Map(
        (letterTypes ?? []).map((type) => [type.id, { icon: type.icon, name: type.name }] as const),
      ),
    [letterTypes],
  );
  const fields = useLetterTableFields({
    box,
    typeGlyphs,
    showClosedReason: box === 'new' && closedUnregistered,
  });

  const split = useMemo(
    () => splitAttributeFilter(toolbar.filters, definitionList),
    [toolbar.filters, definitionList],
  );
  const { server: journalFilters, serverFieldIds } = useMemo(
    () => extractServerLetterFilters(toolbar.filters, box, closedUnregistered),
    [toolbar.filters, box, closedUnregistered],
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
          mobileInlineStart={
            box === 'new' ? (
              <NewBoxModeToggle
                closedUnregistered={closedUnregistered}
                onChange={setClosedUnregistered}
              />
            ) : undefined
          }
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
                    setClosedUnregistered(false);
                  },
                }
              : undefined
          }
          left={
            box === 'new' ? (
              <div className="flex shrink-0 flex-nowrap items-center gap-2">
                <Button onClick={() => setManualOpen(true)} className="shrink-0">
                  <FilePlus2 data-icon="inline-start" />
                  {ui.common.create}
                </Button>
                <NewBoxModeToggle
                  closedUnregistered={closedUnregistered}
                  onChange={setClosedUnregistered}
                />
              </div>
            ) : box === 'outgoing' ? (
              <Button onClick={() => setOutgoingOpen(true)} className="shrink-0">
                <FilePlus2 data-icon="inline-start" />
                {ui.letters.outgoing.createButton}
              </Button>
            ) : undefined
          }
          right={!isMobile ? <ViewSettings viewKey={viewKey} defs={fields} /> : undefined}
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
            onHoverRow={(letter) => prefetch(letter.id)}
            onOpenRow={(letter, rowEl) =>
              openCard({ kind: 'letter', id: letter.id }, rowEl.getBoundingClientRect())
            }
            rowMenu={(letter) => makeCardRowMenuItems({ kind: 'letter', id: letter.id }, openCard)}
            ext={{
              serverSort,
              onServerSortCycle: (fieldId) =>
                ext.cycleColumnSort(fieldId, (id) => letterListFieldOfColumn(id)),
              isServerSortable: (field: { id: string }) =>
                letterListFieldOfColumn(field.id) !== null,
              groups: ext.group
                ? {
                    buckets: activeQuery.data?.pages[0]?.groups ?? [],
                    keyOf: (letter) => letterRowValue(letter, ext.group!.field),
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
      {isMobile && (box === 'new' || (box === 'outgoing' && canCreateOutgoing)) ? (
        <MobileFab
          label={box === 'outgoing' ? ui.letters.outgoing.createButton : ui.common.create}
          onClick={() => (box === 'outgoing' ? setOutgoingOpen(true) : setManualOpen(true))}
        />
      ) : null}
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
