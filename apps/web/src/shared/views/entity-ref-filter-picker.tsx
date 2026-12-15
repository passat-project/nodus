import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { filtersStrings } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../api-client.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import type { EntityRefFilterKind } from './list-filters.js';

interface RefOption {
  id: string;
  label: string;
}

/** Асинхронный серверный поиск записей для 5 ссылочных типов кастомных полей (#1319 Р7). */
async function searchEntityRefs(
  refKind: EntityRefFilterKind,
  search: string,
  registryId?: string,
): Promise<RefOption[]> {
  const qs = new URLSearchParams({ limit: '25' });
  if (search.trim()) qs.set('search', search.trim());
  switch (refKind) {
    case 'counterparty': {
      const res = await api<{ items: { id: string; shortName: string }[] }>(
        `/counterparties?${qs.toString()}`,
      );
      return res.items.map((c) => ({ id: c.id, label: c.shortName }));
    }
    case 'task': {
      qs.set('scope', 'all');
      const res = await api<{ items: { id: string; number: number; title: string }[] }>(
        `/tasks?${qs.toString()}`,
      );
      return res.items.map((t) => ({ id: t.id, label: `ПП-${t.number} ${t.title}` }));
    }
    case 'letter': {
      const res = await api<{
        items: { id: string; regNumber: string | null; subject: string }[];
      }>(`/letters?${qs.toString()}`);
      return res.items.map((l) => ({
        id: l.id,
        label: l.regNumber ? `${l.regNumber} · ${l.subject}` : l.subject,
      }));
    }
    case 'registry_row': {
      if (!registryId) return [];
      const res = await api<{ items: { id: string; displayTitle?: string }[] }>(
        `/registries/${registryId}/rows?${qs.toString()}`,
      );
      return res.items.map((r) => ({ id: r.id, label: r.displayTitle ?? r.id.slice(0, 8) }));
    }
    case 'node':
      return [];
  }
}

/** Пикер ссылочных кастомных полей (`counterparty | task | letter | node | registry_row`, #1319 Р7). */
export function EntityRefFilterPicker({
  refKind,
  registryId,
  selectedIds,
  labels,
  onChange,
  ariaLabel,
}: {
  refKind: EntityRefFilterKind;
  registryId?: string;
  selectedIds: readonly string[];
  labels?: Readonly<Record<string, string>>;
  onChange: (ids: string[], nextLabels: Record<string, string>) => void;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const debounced = useDebouncedValue(text, 250);
  const s = filtersStrings.panel;

  const query = useQuery({
    queryKey: ['entity-ref-filter', refKind, registryId ?? '', debounced],
    queryFn: () => searchEntityRefs(refKind, debounced, registryId),
    enabled: open,
    staleTime: 30_000,
  });
  const items = query.data ?? [];

  const toggle = (opt: RefOption) => {
    const nextLabels = { ...(labels ?? {}), [opt.id]: opt.label };
    if (selectedIds.includes(opt.id)) {
      onChange(
        selectedIds.filter((id) => id !== opt.id),
        nextLabels,
      );
    } else {
      onChange([...selectedIds, opt.id], nextLabels);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className="flex h-8 w-full items-center gap-1 overflow-hidden rounded-lg border border-input bg-transparent px-2 text-left text-xs transition-colors hover:border-border dark:bg-input/30"
        >
          {selectedIds.length === 0 ? (
            <span className="text-muted-foreground">{filtersStrings.advanced.enterValue}</span>
          ) : (
            selectedIds.map((id) => {
              const label = labels?.[id] ?? s.inaccessibleRef;
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 rounded bg-accent px-1.5 py-0.5 text-xs text-foreground"
                >
                  <span>{label}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`${filtersStrings.subjectPicker.removeTokenAria} ${label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange(
                        selectedIds.filter((x) => x !== id),
                        { ...(labels ?? {}) },
                      );
                    }}
                    className="cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" strokeWidth={1.75} />
                  </span>
                </span>
              );
            })
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[22rem] p-2"
        onEscapeKeyDown={(e) => {
          e.stopPropagation();
          setOpen(false);
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={s.addFieldSearch}
          className="mb-2 h-8 text-xs"
        />
        <div className="max-h-56 overflow-y-auto">
          {items.map((opt) => {
            const active = selectedIds.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => toggle(opt)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
                  active && 'bg-accent font-medium',
                )}
              >
                <span className="min-w-0 flex-1">{opt.label}</span>
                {active ? <Check className="size-3.5 text-primary" /> : null}
              </button>
            );
          })}
          {!query.isPending && items.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-foreground">
              {filtersStrings.subjectPicker.emptySearch}
            </div>
          ) : null}
        </div>
        {selectedIds.length > 0 ? (
          <div className="mt-1 flex justify-end border-t border-border/60 pt-1.5">
            <Button
              type="button"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => onChange([], {})}
            >
              {filtersStrings.subjectPicker.clear}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
