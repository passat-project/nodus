import { Search, X } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { CustomFieldValueView, refsById } from '../../custom-fields/value-view.js';
import { EditorTrigger, type EditorProps } from '../../custom-fields/editors/editor-kit.js';
import { useRegistryRowLookup } from '../api/registries-api.js';

/**
 * Редактор значения портального атрибута типа `registry_row` (#636):
 * единый выпадающий пикер шириной поля с серверным поиском видимых строк
 * целевого реестра (`definition.settings.registryId`).
 */
export function RegistryRowEditor(props: EditorProps) {
  const registryId = props.definition.settings.registryId ?? null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const debounced = useDebouncedValue(text.trim(), 250);
  const { data, isFetching } = useRegistryRowLookup(registryId, debounced, {
    enabled: open && Boolean(registryId),
  });

  const items = data?.items ?? [];

  const handleSelect = (id: string, label: string) => {
    if (props.value === id) {
      setOpen(false);
      setText('');
      return;
    }
    props.onCommit(id, [
      {
        kind: 'registry_row',
        id,
        name: label,
        avatarUrl: null,
        archived: false,
        color: null,
      },
    ]);
    setOpen(false);
    setText('');
  };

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
          disabled={props.disabled || !registryId}
          ariaLabel={props.definition.name}
          open={open}
        >
          <CustomFieldValueView
            definition={props.definition}
            value={props.value}
            refs={refsById(props.refs)}
            interactive={false}
          />
        </EditorTrigger>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-64 p-1.5"
      >
        <div className="relative mb-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={ui.registries.searchLookup}
            aria-label={ui.common.search}
            className="h-8 pl-8 text-sm"
            autoFocus
          />
        </div>
        <div className="max-h-60 overflow-y-auto" data-no-scrollbar>
          {props.value ? (
            <button
              type="button"
              onClick={() => {
                props.onCommit(null, []);
                setOpen(false);
                setText('');
              }}
              className="mb-0.5 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            >
              <X className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="leading-none pt-px">{ui.registries.picker.clear}</span>
            </button>
          ) : null}
          {isFetching && items.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {ui.common.loading}
            </p>
          ) : items.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {ui.registries.picker.empty}
            </p>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id, item.label)}
                className={cn(
                  'flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
                  props.value === item.id ? 'bg-accent/50 text-port' : 'text-foreground',
                )}
              >
                <span className="w-full truncate leading-snug">{item.label}</span>
                {item.subtitle ? (
                  <span className="w-full truncate text-xs text-muted-foreground">
                    {item.subtitle}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
