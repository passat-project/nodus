import { useState } from 'react';
import { ui } from '@nodus/contracts';

import { useCounterpartyOptions } from '../../counterparties/queries.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';

/**
 * Контрагент: выбор из живого справочника CRM (порт работает и при
 * выключенном флаге модуля, Р11) в едином стандарте выпадающих пикеров
 * (`ProjectPicker` / `CounterpartyCombobox`): поиск в шапке, просторные строки
 * с иконкой и УНП, ширина строго по полю в формах и `22rem` в карточках.
 */
export function CounterpartyEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const { data: options = [] } = useCounterpartyOptions(query);

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText('');
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={text}
      onSearchChange={setText}
      searchPlaceholder={ui.counterparties.searchPlaceholder}
      isEmpty={options.length === 0}
      emptyText={ui.counterparties.empty}
      trigger={
        <EditorTrigger
          variant={props.variant}
          disabled={props.disabled}
          ariaLabel={props.definition.name}
          open={open}
        >
          <CustomFieldValueView
            definition={props.definition}
            value={props.value}
            refs={refsById(props.refs)}
          />
        </EditorTrigger>
      }
    >
      {options.map((counterparty) => {
        const on = props.value === counterparty.id;
        return (
          <EntityPickerOption
            key={counterparty.id}
            selected={on}
            onSelect={() => {
              props.onCommit(counterparty.id, [
                {
                  kind: 'counterparty',
                  id: counterparty.id,
                  name: counterparty.shortName,
                  avatarUrl: null,
                  archived: counterparty.archivedAt !== null,
                },
              ]);
              setOpen(false);
              setText('');
            }}
          >
            <span className="min-w-0 flex-1 truncate">{counterparty.shortName}</span>
            {counterparty.unp ? (
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                {counterparty.unp}
              </span>
            ) : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
