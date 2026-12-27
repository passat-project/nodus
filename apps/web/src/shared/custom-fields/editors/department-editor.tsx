import { Check } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useDepartmentsList } from '../../api/departments-list.js';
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
 * Подразделение (управленческое дерево, одиночный и множественный `#1748`):
 * уровень вложенности — отступом, архивные приглушены и недоступны для нового выбора.
 */
export function DepartmentEditor(props: EditorProps) {
  const multiple = isMultipleCustomField(props.definition);
  const departments = useDepartmentsList();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<MultiPickerTab>('all');
  const ids = selectedIdsOf(props.value);
  const selected = new Set(ids);
  const effectiveTab: MultiPickerTab =
    multiple && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';

  const resolvedRefs = useMemo(() => {
    const map = new Map(refsById(props.refs));
    for (const id of ids) {
      if (map.has(id)) continue;
      const matched = departments.find((department) => department.id === id);
      if (matched) {
        map.set(matched.id, {
          kind: 'department',
          id: matched.id,
          name: matched.name,
          avatarUrl: null,
          archived: !matched.isActive,
        });
      }
    }
    return map;
  }, [props.refs, ids, departments]);

  const baseList =
    effectiveTab === 'selected' ? departments.filter((d) => selected.has(d.id)) : departments;
  // Локальная фильтрация отделов с поддержкой автосмены раскладки.
  const visible = filterWithLayoutFallback(baseList, query, (d, q) =>
    d.name.toLowerCase().includes(q),
  );

  function toggle(id: string) {
    const matched = departments.find((d) => d.id === id);
    const ref = matched
      ? [
          {
            kind: 'department' as const,
            id: matched.id,
            name: matched.name,
            avatarUrl: null,
            archived: !matched.isActive,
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
    setQuery('');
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
      onSearchChange={departments.length > 6 ? setQuery : undefined}
      searchPlaceholder={ui.common.searchPlaceholder}
      isEmpty={visible.length === 0}
      emptyText={ui.common.empty}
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
            refs={resolvedRefs}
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
          >
            <CustomFieldValueView
              definition={props.definition}
              value={props.value}
              refs={resolvedRefs}
              interactive={false}
            />
          </EditorTrigger>
        )
      }
    >
      {visible.map((department) => {
        const on = selected.has(department.id);
        return (
          <EntityPickerOption
            key={department.id}
            selected={on}
            disabled={!department.isActive && !on}
            onSelect={() => toggle(department.id)}
            style={{ paddingLeft: effectiveTab === 'selected' ? 8 : 8 + department.depth * 14 }}
            className={cn(!department.isActive && 'opacity-50')}
          >
            {multiple ? <MultiCheckBox checked={on} /> : null}
            <span className="min-w-0 flex-1 truncate">{department.name}</span>
            {!multiple && on ? (
              <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} />
            ) : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
