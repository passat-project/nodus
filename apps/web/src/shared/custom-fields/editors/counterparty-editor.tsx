import { Building2, Check, Search } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useCounterpartyOptions } from '../../counterparties/queries.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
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
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText('');
      }}
    >
      <PopoverTrigger asChild>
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
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn(
          'p-0',
          props.variant === 'form' ? 'w-[var(--radix-popover-trigger-width)]' : 'w-[22rem]',
        )}
      >
        <div className="border-b border-border p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={ui.counterparties.searchPlaceholder}
              aria-label={ui.common.search}
              className="h-8 pl-8 text-sm"
              autoFocus
            />
          </div>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5" data-no-scrollbar>
          {options.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              {query ? ui.filters.notFound : ui.counterparties.empty}
            </div>
          ) : (
            options.map((counterparty) => {
              const on = props.value === counterparty.id;
              return (
                <button
                  key={counterparty.id}
                  type="button"
                  onClick={() => {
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
                    // Программное закрытие минует onOpenChange — строку поиска
                    // чистим здесь (канон поповеров-пикеров).
                    setText('');
                  }}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-accent',
                    on && 'bg-accent/60',
                  )}
                >
                  <Building2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{counterparty.shortName}</span>
                  {counterparty.unp ? (
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      {counterparty.unp}
                    </span>
                  ) : null}
                  {on ? (
                    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
