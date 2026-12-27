import { Check } from 'lucide-react';
import { useState } from 'react';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../ui/board/stage-tone.js';
import { useDictionaryItems } from '../../dictionaries/queries.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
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

/**
 * Список (одиночный и множественный по `settings.multiple`, #1748):
 * варианты — элементы справочника (I15). В множественном режиме список
 * стабилен (чекбоксы на месте), а вкладка «Выбрано» показывает отмеченные.
 */
export function ListEditor(props: EditorProps) {
  const multiple = isMultipleCustomField(props.definition);
  const code = props.definition.dictionary?.code ?? null;
  const { data: items = [] } = useDictionaryItems(code);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<MultiPickerTab>('all');
  const ids = selectedIdsOf(props.value);
  const selected = new Set<string>(ids);
  const effectiveTab: MultiPickerTab =
    multiple && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';

  const baseItems =
    effectiveTab === 'selected' ? items.filter((item) => selected.has(item.id)) : items;
  // Фильтрация элементов справочника с поддержкой автосмены раскладки.
  const visible = filterWithLayoutFallback(baseItems, query, (item, q) =>
    item.name.toLowerCase().includes(q),
  );

  function refsFor(targetIds: readonly string[]) {
    return items
      .filter((item) => targetIds.includes(item.id))
      .map((item) => ({
        kind: 'dictionary_item' as const,
        id: item.id,
        name: item.name,
        avatarUrl: null,
        archived: !item.isActive,
        color: item.color ?? null,
      }));
  }

  function toggle(id: string) {
    if (multiple) {
      const next = selected.has(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
      props.onCommit(next.length > 0 ? next : null, refsFor(next));
      return;
    }
    if (props.value !== id) props.onCommit(id, refsFor([id]));
    setOpen(false);
    setQuery('');
  }

  const refsMap = new Map(refsById(props.refs));
  for (const item of items) {
    if (selected.has(item.id) && !refsMap.has(item.id)) {
      refsMap.set(item.id, {
        kind: 'dictionary_item',
        id: item.id,
        name: item.name,
        avatarUrl: null,
        archived: !item.isActive,
        color: item.color ?? null,
      });
    }
  }

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery('');
          setTab('all');
        }
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={query}
      onSearchChange={items.length > 5 ? setQuery : undefined}
      searchPlaceholder={ui.common.searchPlaceholder}
      isEmpty={visible.length === 0}
      emptyText={ui.filters.notFound}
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
              setQuery('');
              setTab('all');
            }}
          />
        ) : !props.disabled && ids.length > 0 ? (
          <SinglePickerClearFooter
            onClear={() => {
              props.onCommit(null, []);
              setOpen(false);
              setQuery('');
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
            onRemove={toggle}
          />
        ) : (
          <EditorTrigger
            variant={props.variant}
            disabled={props.disabled}
            ariaLabel={props.definition.name}
            open={open}
            multiline={props.variant === 'inline'}
          >
            <CustomFieldValueView
              definition={props.definition}
              value={props.value}
              refs={refsMap}
              wrap={props.variant === 'inline'}
              interactive={false}
            />
          </EditorTrigger>
        )
      }
    >
      {visible.map((item) => {
        const on = selected.has(item.id);
        return (
          <EntityPickerOption key={item.id} selected={on} onSelect={() => toggle(item.id)}>
            {multiple ? <MultiCheckBox checked={on} /> : null}
            {item.color ? (
              <span
                className={cn('size-[0.3rem] shrink-0 rounded-full', stageTone[item.color].dot)}
                aria-hidden
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {!multiple && on ? (
              <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} />
            ) : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
