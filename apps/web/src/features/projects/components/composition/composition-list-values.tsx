import { useMemo, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { CustomFieldDefinition, FolderNodeDisplay, FolderTreeNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';

const c = ui.projectScheme.forms.composition;

/** Извлекает короткий шифр до тире « — » для режима `short_chips` (иначе отдаёт имя целиком). */
function compactOptionLabel(name: string): { short: string; full: string } {
  const sep = name.indexOf(' — ');
  if (sep > 0 && sep <= 12) {
    return { short: name.slice(0, sep), full: name };
  }
  return { short: name, full: name };
}

/**
 * Выбор значений справочника для узла режима `list_values` (#468):
 * поддерживает 3 настраиваемых вида (`display`):
 * - `chips` — кнопки-чипы с явной галочкой множественного выбора и полным названием;
 * - `short_chips` — компактные пилюли-коды до тире « — » с галочкой и расшифровкой в `title`;
 * - `select` — выпадающий мультиселект с поиском для больших справочников.
 */
export function ListValuesNodeControl({
  node,
  label,
  contextNote,
  hint,
  display = 'chips',
  nodeFieldDefs,
  selected,
  disabled,
  onChange,
}: {
  node: FolderTreeNode;
  label?: string;
  contextNote?: string | null;
  hint?: string | null;
  display?: FolderNodeDisplay;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selected: readonly string[];
  disabled: boolean;
  onChange: (nextIds: string[]) => void;
}) {
  const def = nodeFieldDefs.find((d) => d.id === node.listFieldId) ?? null;
  const { data: items = [] } = useDictionaryItems(def?.dictionary?.code ?? null);
  const visibleItems = useMemo(() => {
    const allowedSet = node.allowedOptionIds ? new Set(node.allowedOptionIds) : null;
    return items.filter((item) => item.isActive && (!allowedSet || allowedSet.has(item.id)));
  }, [items, node.allowedOptionIds]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggle = (id: string) => {
    const next = selectedSet.has(id) ? selected.filter((x) => x !== id) : [...selected, id];
    onChange(next);
  };

  const title = label ?? node.name;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-1.5">
          <NodeLabel label={title} count={selected.length > 0 ? selected.length : undefined} />
          {contextNote ? (
            <span className="text-xs font-normal text-muted-foreground">{contextNote}</span>
          ) : null}
        </div>
        {visibleItems.length > 0 && !disabled ? (
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onChange(visibleItems.map((i) => i.id))}
            >
              {c.selectAll}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onChange([])}
            >
              {c.clearAll}
            </Button>
          </div>
        ) : null}
      </div>

      {display === 'select' ? (
        <MultiSelectDropdown
          items={visibleItems}
          selected={selected}
          selectedSet={selectedSet}
          disabled={disabled}
          onToggle={toggle}
        />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {visibleItems.map((item) => {
            const active = selectedSet.has(item.id);
            const { short, full } =
              display === 'short_chips'
                ? compactOptionLabel(item.name)
                : { short: item.name, full: item.name };
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                title={full}
                onClick={() => toggle(item.id)}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-default',
                  active
                    ? 'border-primary/50 bg-primary/15 text-primary'
                    : 'border-border/60 bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/40 bg-transparent',
                  )}
                >
                  {active ? <Check className="size-3" strokeWidth={2.5} /> : null}
                </span>
                <span className="optical-center">{short}</span>
              </button>
            );
          })}
        </div>
      )}

      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Выпадающий мультиселект с поиском для больших справочников (`display === 'select'`). */
function MultiSelectDropdown({
  items,
  selected,
  selectedSet,
  disabled,
  onToggle,
}: {
  items: readonly { id: string; name: string }[];
  selected: readonly string[];
  selectedSet: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
  }, [items, query]);

  const selectedItems = useMemo(
    () => items.filter((item) => selectedSet.has(item.id)),
    [items, selectedSet],
  );

  return (
    <div className="flex flex-col gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-60"
          >
            <span
              className={cn('min-w-0 truncate', selected.length === 0 && 'text-muted-foreground')}
            >
              {selected.length === 0
                ? c.selectOptionsPlaceholder
                : c.selectOptionsCount.replace('{count}', String(selected.length))}
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--radix-popover-trigger-width)] min-w-60 p-1.5"
        >
          <div className="flex items-center gap-1.5 border-b border-border/60 px-2 pb-1.5">
            <Search className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <input
              type="text"
              value={query}
              placeholder={c.selectOptionsSearchPlaceholder}
              className="h-6 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="mt-1 flex max-h-52 flex-col gap-0.5 overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">{c.selectOptionsEmpty}</p>
            ) : (
              filtered.map((item) => {
                const active = selectedSet.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onToggle(item.id)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60',
                      active ? 'font-medium text-foreground' : 'text-secondary-foreground',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-muted-foreground/40 bg-transparent',
                      )}
                    >
                      {active ? <Check className="size-3" strokeWidth={2.5} /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={item.name}>
                      {item.name}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>

      {selectedItems.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {selectedItems.map((item) => (
            <span
              key={item.id}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs font-medium text-foreground"
            >
              <span className="max-w-48 truncate" title={item.name}>
                {item.name}
              </span>
              {!disabled ? (
                <button
                  type="button"
                  aria-label={`${c.previewRemoveFolder}: ${item.name}`}
                  onClick={() => onToggle(item.id)}
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="size-3" strokeWidth={2} />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
