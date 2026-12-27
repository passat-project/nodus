import { Check } from 'lucide-react';
import { useState } from 'react';
import type { CounterpartyListItem, CustomFieldRef } from '@nodus/contracts';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';

import { useCounterpartyOptions } from '../../counterparties/queries.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { useSanitizedFilterTree } from '../filter-tree-sanitize.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';
import { MultiEditorTrigger } from './multi-editor-trigger.js';
import {
  MultiCheckBox,
  MultiPickerFooter,
  SinglePickerClearFooter,
  selectedIdsOf,
  type MultiPickerTab,
} from './multi-picker-sections.js';

/** Преобразует контрагента в `CustomFieldRef` с УНП. */
function cpRefOf(counterparty: CounterpartyListItem): CustomFieldRef {
  return {
    kind: 'counterparty',
    id: counterparty.id,
    name: counterparty.shortName,
    avatarUrl: null,
    archived: counterparty.archivedAt !== null,
    hint: counterparty.unp ?? null,
  };
}

/**
 * Контрагент (одиночный и множественный `#1748` + `filterTree` `#1749`):
 * выбор из живого справочника CRM с серверным поиском и фильтром определения.
 */
export function CounterpartyEditor(props: EditorProps) {
  const multiple = isMultipleCustomField(props.definition);
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [tab, setTab] = useState<MultiPickerTab>('all');
  const query = useDebouncedValue(text.trim(), 250);
  const { data: options = [], isError, refetch } = useCounterpartyOptions(query, open, filterTree);

  const ids = selectedIdsOf(props.value);
  const selected = new Set(ids);
  const effectiveTab: MultiPickerTab =
    multiple && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';
  const refsMap = new Map(refsById(props.refs));
  const byId = new Map(options.map((c) => [c.id, c]));
  // Локальная фильтрация выбранных контрагентов с поддержкой смены раскладки.
  const filteredSelectedIds = filterWithLayoutFallback(ids, text, (id, q) => {
    const live = byId.get(id);
    const ref = refsMap.get(id);
    const name = (live?.shortName ?? ref?.name ?? ui.customFields.block.unavailable).toLowerCase();
    const unp = (live?.unp ?? ref?.hint ?? '').toLowerCase();
    return name.includes(q) || unp.includes(q);
  });

  function toggle(id: string, item?: CounterpartyListItem) {
    const ref = item ? [cpRefOf(item)] : undefined;
    if (multiple) {
      const next = selected.has(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
      props.onCommit(next.length > 0 ? next : null, ref);
      return;
    }
    if (props.value !== id) props.onCommit(id, ref);
    setOpen(false);
    setText('');
  }

  const renderRow = (counterparty: CounterpartyListItem) => {
    const on = selected.has(counterparty.id);
    return (
      <EntityPickerOption
        key={counterparty.id}
        selected={on}
        onSelect={() => toggle(counterparty.id, counterparty)}
      >
        {multiple ? <MultiCheckBox checked={on} /> : null}
        <span className="min-w-0 flex-1 truncate">{counterparty.shortName}</span>
        {counterparty.unp ? (
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {counterparty.unp}
          </span>
        ) : null}
        {!multiple && on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
      </EntityPickerOption>
    );
  };

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setText('');
          setTab('all');
        }
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={text}
      onSearchChange={setText}
      searchPlaceholder={ui.counterparties.searchPlaceholder}
      isError={effectiveTab === 'all' && isError}
      onRetry={() => void refetch()}
      isEmpty={
        effectiveTab === 'selected' ? filteredSelectedIds.length === 0 : options.length === 0
      }
      emptyText={ui.counterparties.empty}
      footer={
        multiple ? (
          <MultiPickerFooter
            count={ids.length}
            tab={effectiveTab}
            onTabChange={setTab}
            onClear={() => {
              props.onCommit(null, []);
              setTab('all');
            }}
            onDone={() => {
              setOpen(false);
              setText('');
              setTab('all');
            }}
          />
        ) : !props.disabled && ids.length > 0 ? (
          <SinglePickerClearFooter
            onClear={() => {
              props.onCommit(null, []);
              setOpen(false);
              setText('');
            }}
          />
        ) : undefined
      }
      trigger={
        multiple ? (
          <MultiEditorTrigger
            definition={props.definition}
            ids={ids}
            refs={refsMap}
            variant={props.variant}
            disabled={props.disabled}
            open={open}
            onOpen={() => {
              setTab('all');
              setOpen((prev) => !prev);
            }}
            onOpenSelected={() => {
              setTab('selected');
              setOpen(true);
            }}
            onRemove={(id) => toggle(id)}
          />
        ) : (
          <EditorTrigger
            variant={props.variant}
            disabled={props.disabled}
            ariaLabel={props.definition.name}
            open={open}
          >
            <CustomFieldValueView
              definition={props.definition}
              value={props.value}
              refs={refsMap}
              interactive={false}
            />
          </EditorTrigger>
        )
      }
    >
      {effectiveTab === 'selected'
        ? filteredSelectedIds.map((id) => {
            const live = byId.get(id);
            if (live) return renderRow(live);
            const fallback = refsMap.get(id);
            return (
              <EntityPickerOption key={id} selected onSelect={() => toggle(id)}>
                <MultiCheckBox checked />
                <span className="min-w-0 flex-1 truncate opacity-75">
                  {fallback?.name ?? ui.customFields.block.unavailable}
                </span>
                {fallback?.archived ? (
                  <span className="inline-flex h-[18px] shrink-0 items-center rounded bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">
                    <span className="optical-center">{ui.customFields.bind.archived}</span>
                  </span>
                ) : null}
              </EntityPickerOption>
            );
          })
        : options.map(renderRow)}
    </EntityPickerPopover>
  );
}
