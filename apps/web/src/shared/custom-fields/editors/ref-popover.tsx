import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { CustomFieldRefKind } from '@nodus/contracts';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';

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

/** Элемент списка выбора ссылки на запись. */
export interface RefOption {
  id: string;
  label: string;
  hint?: string;
}

/** Строка варианта в поповере ссылок на записи. */
function OptionRow({
  option,
  on,
  multiple,
  onClick,
}: {
  option: RefOption;
  on: boolean;
  multiple: boolean;
  onClick: () => void;
}) {
  return (
    <EntityPickerOption selected={on} onSelect={onClick}>
      {multiple ? <MultiCheckBox checked={on} /> : null}
      <span className="min-w-0 flex-1 truncate">{option.label}</span>
      {option.hint ? (
        <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
          {option.hint}
        </span>
      ) : null}
      {!multiple && on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
    </EntityPickerOption>
  );
}

/**
 * Общий поповер ссылок на записи (задача, письмо, папка) с поддержкой
 * одиночного и множественного режима (#1748) и вкладки «Выбрано».
 */
export function RefPopover({
  props,
  kind,
  options,
  text,
  onTextChange,
  header,
  onPick,
  onClosed,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  clientFilter = true,
  isError = false,
  onRetry,
}: {
  props: EditorProps;
  kind: CustomFieldRefKind;
  options: RefOption[];
  text: string;
  onTextChange: (next: string) => void;
  header?: ReactNode;
  onPick?: (option: RefOption) => void;
  onClosed?: () => void;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  /** Применять ли клиентскую фильтрацию `options` (для серверного поиска отключается). */
  clientFilter?: boolean;
  /** Ошибка загрузки опций с сервера (показывает «Повторить» внутри поповера). */
  isError?: boolean;
  onRetry?: () => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const [tab, setTab] = useState<MultiPickerTab>('all');
  const open = controlledOpen ?? innerOpen;
  const setOpen = controlledOnOpenChange ?? setInnerOpen;
  const multiple = isMultipleCustomField(props.definition);
  const ids = selectedIdsOf(props.value);
  const selected = new Set(ids);
  const effectiveTab: MultiPickerTab =
    multiple && !onPick && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';
  const refsMap = refsById(props.refs);

  // Локальная фильтрация опций по подписи и подсказке (для серверных списков отключается через `clientFilter: false`).
  const visible = clientFilter
    ? filterWithLayoutFallback(
        options,
        text,
        (option, q) =>
          option.label.toLowerCase().includes(q) ||
          (option.hint?.toLowerCase().includes(q) ?? false),
      )
    : options;

  const close = () => {
    setOpen(false);
    onTextChange('');
    setTab('all');
    onClosed?.();
  };

  function toggleCommit(id: string, option?: RefOption) {
    const ref = option
      ? [
          {
            kind,
            id: option.id,
            name: option.label,
            avatarUrl: null,
            archived: false,
            color: null,
            hint: option.hint ?? null,
          },
        ]
      : undefined;
    if (multiple) {
      const next = selected.has(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
      props.onCommit(next.length > 0 ? next : null, ref);
      return;
    }
    if (props.value !== id) props.onCommit(id, ref);
    close();
  }

  const optionById = new Map(options.map((o) => [o.id, o]));
  // Фильтруем выбранные ссылки на вкладке «Выбрано» по названию и подсказке с поддержкой смены раскладки.
  const filteredSelectedIds = filterWithLayoutFallback(ids, text, (id, q) => {
    const live = optionById.get(id);
    const ref = refsMap.get(id);
    const label = (live?.label ?? ref?.name ?? ui.customFields.block.unavailable).toLowerCase();
    const hint = (live?.hint ?? ref?.hint ?? '').toLowerCase();
    return label.includes(q) || hint.includes(q);
  });

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          onTextChange('');
          setTab('all');
          onClosed?.();
        }
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      header={header}
      searchValue={text}
      onSearchChange={onTextChange}
      searchPlaceholder={ui.common.searchPlaceholder}
      isError={effectiveTab === 'all' && isError}
      onRetry={onRetry}
      isEmpty={
        effectiveTab === 'selected' ? filteredSelectedIds.length === 0 : visible.length === 0
      }
      emptyText={ui.filters.notFound}
      footer={
        multiple ? (
          <MultiPickerFooter
            count={ids.length}
            tab={onPick ? undefined : effectiveTab}
            onTabChange={onPick ? undefined : setTab}
            onClear={() => {
              props.onCommit(null, []);
              setTab('all');
            }}
            onDone={close}
          />
        ) : !props.disabled && ids.length > 0 ? (
          <SinglePickerClearFooter
            onClear={() => {
              props.onCommit(null, []);
              close();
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
              setOpen(!open);
            }}
            onOpenSelected={() => {
              if (!onPick) setTab('selected');
              setOpen(true);
            }}
            onRemove={(id) => toggleCommit(id)}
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
            const live = optionById.get(id);
            const fallback = refsMap.get(id);
            return (
              <OptionRow
                key={`sel-${id}`}
                option={
                  live ?? {
                    id,
                    label: fallback?.name ?? ui.customFields.block.unavailable,
                    hint: fallback?.hint ?? undefined,
                  }
                }
                on
                multiple
                onClick={() => toggleCommit(id, live)}
              />
            );
          })
        : visible.map((option) => (
            <OptionRow
              key={option.id}
              option={option}
              on={!onPick && selected.has(option.id)}
              multiple={multiple && !onPick}
              onClick={() => (onPick ? onPick(option) : toggleCommit(option.id, option))}
            />
          ))}
    </EntityPickerPopover>
  );
}
