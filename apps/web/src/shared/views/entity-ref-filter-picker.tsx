import { ArrowLeft, Check, X } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  filterWithLayoutFallback,
  filtersStrings,
  type ProjectStructureResponse,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../api-client.js';
import { projectNodePathOptions } from '../api/project-structure.js';
import { projectsAvailable } from '../api/projects-available.js';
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
  nodeProjectId?: string | null,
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
      return res.items.map((t) => ({
        id: t.id,
        label: filtersStrings.panel.taskRefLabel(t.number, t.title),
      }));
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
    case 'node': {
      if (!nodeProjectId) {
        const pQs = new URLSearchParams({ limit: '30' });
        if (search.trim()) pQs.set('search', search.trim());
        const res = await api<{ items: { id: string; name: string; code?: string | null }[] }>(
          `/projects?${pQs.toString()}`,
        );
        return res.items.map((p) => ({
          id: p.id,
          label: p.code ? `${p.code} ${p.name}` : p.name,
        }));
      }
      const res = await api<ProjectStructureResponse>(`/projects/${nodeProjectId}/structure`);
      const all = projectNodePathOptions(res.nodes);
      const q = search.trim();
      return q
        ? filterWithLayoutFallback(all, q, (n, needle) => n.label.toLowerCase().includes(needle))
        : all;
    }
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
  const [nodeProject, setNodeProject] = useState<RefOption | null>(null);
  /** Локальный кэш подписей выбранных записей (для сценариев без внешнего `labels`). */
  const [pickedLabels, setPickedLabels] = useState<Record<string, string>>({});
  const debounced = useDebouncedValue(text, 250);
  const s = filtersStrings.panel;
  const available = refKind !== 'node' || projectsAvailable();
  const pickingProjectStep = refKind === 'node' && nodeProject === null;

  const query = useQuery({
    queryKey: ['entity-ref-filter', refKind, registryId ?? '', nodeProject?.id ?? '', debounced],
    queryFn: () => searchEntityRefs(refKind, debounced, registryId, nodeProject?.id ?? null),
    enabled: open && available,
    staleTime: 30_000,
  });
  const items = available ? (query.data ?? []) : [];

  /** Управляет открытием поповера и сбрасывает двухшаговый выбор папки при закрытии. */
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setNodeProject(null);
      setText('');
    }
  };

  const toggle = (opt: RefOption) => {
    setPickedLabels((prev) => ({ ...prev, [opt.id]: opt.label }));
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

  /** Удаляет выбранный чип ссылки по клику или клавише. */
  const removeSelected = (id: string) => {
    onChange(
      selectedIds.filter((x) => x !== id),
      { ...(labels ?? {}) },
    );
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          aria-label={ariaLabel}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              handleOpenChange(!open);
            }
          }}
          className="flex h-8 w-full cursor-pointer items-center gap-1 overflow-hidden rounded-lg border border-input bg-transparent px-2.5 text-left text-sm transition-colors hover:border-border focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          {selectedIds.length === 0 ? (
            <span className="text-muted-foreground">{filtersStrings.advanced.enterValue}</span>
          ) : (
            selectedIds.map((id) => {
              const label =
                labels?.[id] ??
                pickedLabels[id] ??
                items.find((o) => o.id === id)?.label ??
                s.inaccessibleRef;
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
                      removeSelected(id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        removeSelected(id);
                      }
                    }}
                    className="cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" strokeWidth={1.75} />
                  </span>
                </span>
              );
            })
          )}
        </div>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[22rem] p-2"
        onEscapeKeyDown={(e) => {
          e.stopPropagation();
          handleOpenChange(false);
        }}
      >
        {refKind === 'node' && available ? (
          nodeProject ? (
            <div className="mb-1.5 flex items-center gap-1.5 border-b border-border/60 pb-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-1.5 text-xs"
                onClick={() => {
                  setNodeProject(null);
                  setText('');
                }}
              >
                <ArrowLeft className="size-3.5" strokeWidth={1.75} />
                <span>{s.backToProjects}</span>
              </Button>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {nodeProject.label}
              </span>
            </div>
          ) : (
            <div className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
              {s.pickProjectForNode}
            </div>
          )
        ) : null}
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={s.addFieldSearch}
          className="mb-2 h-8 text-sm"
        />
        <div className="max-h-56 overflow-y-auto">
          {items.map((opt) => {
            const active = !pickingProjectStep && selectedIds.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  if (pickingProjectStep) {
                    setNodeProject(opt);
                    setText('');
                  } else {
                    toggle(opt);
                  }
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
                  active && 'bg-accent font-medium',
                )}
              >
                <span className="min-w-0 flex-1">{opt.label}</span>
                {active ? <Check className="size-3.5 text-primary" /> : null}
              </button>
            );
          })}
          {!available || (!query.isPending && items.length === 0) ? (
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
