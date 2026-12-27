import { useState } from 'react';
import type { UserListItem } from '@nodus/contracts';
import { isMultipleCustomField } from '@nodus/contracts';

import { PeoplePicker } from '../../ui/people-picker.js';
import { useSanitizedFilterTree } from '../filter-tree-sanitize.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';
import { MultiEditorTrigger } from './multi-editor-trigger.js';
import {
  MultiPickerFooter,
  SinglePickerClearFooter,
  selectedIdsOf,
} from './multi-picker-sections.js';

/**
 * Сотрудник (одиночный и множественный, #1748): пикер справочника с серверным
 * поиском и поддержкой `settings.filterTree` (#1749). Выбор несёт ссылку
 * (имя, аватар) — карточка показывает значение сразу, не дожидаясь ответа
 * сервера (Р6); сервер проверит активность и права доступа.
 */
export function PeopleEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const multiple = isMultipleCustomField(props.definition);
  const ids = selectedIdsOf(props.value);
  const refsMap = refsById(props.refs);
  const filterTree = useSanitizedFilterTree(props.definition.settings.filterTree ?? null);

  function toggle(userId: string, user?: UserListItem) {
    const ref = user
      ? {
          kind: 'user' as const,
          id: user.id,
          name: user.displayName,
          avatarUrl: user.avatarUrl,
          archived: user.status !== 'active',
        }
      : undefined;
    if (multiple) {
      const next = new Set(ids);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      const list = [...next];
      props.onCommit(list.length > 0 ? list : null, ref ? [ref] : undefined);
      return;
    }
    // Повторный выбор того же сотрудника — не ручная запись (Р5 #632).
    if (props.value !== userId) props.onCommit(userId, ref ? [ref] : undefined);
  }

  function removeId(userId: string) {
    const next = ids.filter((id) => id !== userId);
    props.onCommit(next.length > 0 ? next : null);
  }

  return (
    <PeoplePicker
      open={open}
      onOpenChange={setOpen}
      selectedIds={ids}
      multiple={multiple}
      filterTree={filterTree}
      onToggle={toggle}
      ariaLabel={props.definition.name}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      footer={
        multiple ? (
          <MultiPickerFooter
            count={ids.length}
            onClear={() => props.onCommit(null)}
            onDone={() => setOpen(false)}
          />
        ) : !props.disabled && ids.length > 0 ? (
          <SinglePickerClearFooter
            onClear={() => {
              props.onCommit(null, []);
              setOpen(false);
            }}
          />
        ) : undefined
      }
    >
      {multiple ? (
        <MultiEditorTrigger
          definition={props.definition}
          ids={ids}
          refs={refsMap}
          variant={props.variant}
          disabled={props.disabled}
          open={open}
          onOpen={() => setOpen((prev) => !prev)}
          onRemove={removeId}
        />
      ) : (
        <EditorTrigger
          variant={props.variant}
          disabled={props.disabled}
          ariaLabel={props.definition.name}
        >
          <CustomFieldValueView
            definition={props.definition}
            value={props.value}
            refs={refsMap}
            interactive={false}
          />
        </EditorTrigger>
      )}
    </PeoplePicker>
  );
}
