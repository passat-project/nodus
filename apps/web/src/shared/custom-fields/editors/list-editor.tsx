import { Check } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { stageTone } from '../../ui/board/stage-tone.js';

import { useDictionaryItems } from '../../dictionaries/queries.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';

/**
 * Список и «Список (несколько)»: варианты — элементы справочника (I15),
 * выбираются по id, подписи обновляются вместе со справочником. Один —
 * закрывается после выбора, несколько — остаётся открытым (модель
 * Битрикс24); выбранные отмечены галочкой. Высота зоны списка фиксирована:
 * поиск и фильтрация не меняют габарит поповера (канон оверлеев).
 */
export function ListEditor(props: EditorProps) {
  const multiple = props.definition.type === 'multienum';
  const code = props.definition.dictionary?.code ?? null;
  const { data: items = [] } = useDictionaryItems(code);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = new Set<string>(
    multiple
      ? Array.isArray(props.value)
        ? props.value
        : []
      : typeof props.value === 'string'
        ? [props.value]
        : [],
  );
  const q = query.trim().toLowerCase();
  const visible = q ? items.filter((item) => item.name.toLowerCase().includes(q)) : items;

  function toggle(id: string) {
    if (multiple) {
      const next = new Set(selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      const ids = [...next];
      props.onCommit(ids.length > 0 ? ids : null, refsFor(ids));
      return;
    }
    // Повторный выбор того же варианта — не ручная запись (Р5 #632).
    if (props.value !== id) props.onCommit(id, refsFor([id]));
    // Программное закрытие не идёт через onOpenChange — чистим поиск здесь,
    // иначе поповер откроется со старым фильтром.
    setOpen(false);
    setQuery('');
  }

  function refsFor(ids: readonly string[]) {
    return items
      .filter((item) => ids.includes(item.id))
      .map((item) => ({
        kind: 'dictionary_item' as const,
        id: item.id,
        name: item.name,
        avatarUrl: null,
        archived: !item.isActive,
      }));
  }

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={query}
      onSearchChange={items.length > 5 ? setQuery : undefined}
      searchPlaceholder={ui.common.searchPlaceholder}
      isEmpty={visible.length === 0}
      emptyText={ui.filters.notFound}
      trigger={
        <EditorTrigger
          variant={props.variant}
          disabled={props.disabled}
          ariaLabel={props.definition.name}
          open={open}
          // Правка по месту — без обрезки значения: длинное имя варианта
          // («ОВ — Отопление, вентиляция и кондиционирование воздуха»)
          // переносится строкой ниже, а не уезжает под край узкой панели.
          multiline={props.variant === 'inline' && !multiple}
        >
          <CustomFieldValueView
            definition={props.definition}
            value={props.value}
            refs={refsById(props.refs)}
            wrap={props.variant === 'inline' && !multiple}
          />
        </EditorTrigger>
      }
    >
      {visible.map((item) => {
        const on = selected.has(item.id);
        return (
          <EntityPickerOption key={item.id} selected={on} onSelect={() => toggle(item.id)}>
            {item.color ? (
              <span
                className={cn('size-[0.3rem] shrink-0 rounded-full', stageTone[item.color].dot)}
                aria-hidden
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
