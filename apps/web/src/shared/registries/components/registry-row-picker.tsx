import { Check } from 'lucide-react';
import { useState } from 'react';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';

import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { useSanitizedFilterTree } from '../../custom-fields/filter-tree-sanitize.js';
import { CustomFieldValueView, refsById } from '../../custom-fields/value-view.js';
import { EditorTrigger, type EditorProps } from '../../custom-fields/editors/editor-kit.js';
import { MultiEditorTrigger } from '../../custom-fields/editors/multi-editor-trigger.js';
import {
  MultiCheckBox,
  MultiPickerFooter,
  selectedIdsOf,
  type MultiPickerTab,
} from '../../custom-fields/editors/multi-picker-sections.js';
import { useRegistryRowLookup } from '../api/registries-api.js';

/**
 * Редактор значения портального атрибута типа `registry_row` (#636, #1748):
 * единый `EntityPickerPopover` с серверным поиском видимых строк целевого реестра
 * и поддержкой одиночного и множественного режима без скачков списка.
 */
export function RegistryRowEditor(props: EditorProps) {
  const multiple = isMultipleCustomField(props.definition);
  const registryId = props.definition.settings?.registryId ?? null;
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [tab, setTab] = useState<MultiPickerTab>('all');
  const debounced = useDebouncedValue(text.trim(), 250);
  const { data, isFetching, isError, refetch } = useRegistryRowLookup(registryId, debounced, {
    enabled: open && Boolean(registryId),
    ...(filterTree ? { filterTree } : {}),
  });

  const items = data?.items ?? [];
  const ids = selectedIdsOf(props.value);
  const selected = new Set(ids);
  const effectiveTab: MultiPickerTab =
    multiple && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';
  const refsMap = refsById(props.refs);
  const byId = new Map(items.map((item) => [item.id, item]));
  // Локальная фильтрация вкладки «Выбрано» с поддержкой смены раскладки.
  const filteredSelectedIds = filterWithLayoutFallback(ids, text, (id, q) => {
    const live = byId.get(id);
    const ref = refsMap.get(id);
    const label = (live?.label ?? ref?.name ?? ui.customFields.block.unavailable).toLowerCase();
    return label.includes(q);
  });

  const toggle = (id: string, label?: string) => {
    const ref = label
      ? [
          {
            kind: 'registry_row' as const,
            id,
            name: label,
            avatarUrl: null,
            archived: false,
            color: null,
          },
        ]
      : undefined;
    if (multiple) {
      const next = selected.has(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
      props.onCommit(next.length > 0 ? next : null, ref);
      return;
    }
    if (props.value !== id) props.onCommit(id, ref);
    setOpen(false);
    setText('');
  };

  const renderRow = (item: (typeof items)[number]) => {
    const on = selected.has(item.id);
    return (
      <EntityPickerOption key={item.id} selected={on} onSelect={() => toggle(item.id, item.label)}>
        {multiple ? <MultiCheckBox checked={on} /> : null}
        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <span className="w-full truncate leading-snug">{item.label}</span>
          {item.subtitle ? (
            <span className="w-full truncate text-xs text-muted-foreground">{item.subtitle}</span>
          ) : null}
        </span>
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
      searchPlaceholder={ui.registries.searchLookup}
      searchAriaLabel={ui.common.search}
      isLoading={effectiveTab === 'all' && isFetching && items.length === 0}
      isError={effectiveTab === 'all' && isError}
      onRetry={() => void refetch()}
      isEmpty={effectiveTab === 'selected' ? filteredSelectedIds.length === 0 : items.length === 0}
      emptyText={ui.registries.picker.empty}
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
        ) : ids.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              props.onCommit(null, []);
              setOpen(false);
              setText('');
            }}
            className="w-full rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {ui.registries.picker.clear}
          </button>
        ) : undefined
      }
      trigger={
        multiple ? (
          <MultiEditorTrigger
            definition={props.definition}
            ids={ids}
            refs={refsMap}
            variant={props.variant}
            disabled={props.disabled || !registryId}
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
            disabled={props.disabled || !registryId}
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
              </EntityPickerOption>
            );
          })
        : items.map(renderRow)}
    </EntityPickerPopover>
  );
}
