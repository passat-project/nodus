import { useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { ProjectListItem } from '@nodus/contracts';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';

/**
 * Шаг выбора проекта внутри поповера «Фильтры» (#1259):
 * живой поиск по шифру и названию, `ProjectIdentityIcon` и фиксированная высота
 * списка (`h-[232px]`), чтобы окно не прыгало при фильтрации.
 */
export function SearchProjectFilterStep({
  items,
  selectedId,
  onSelect,
}: {
  items: readonly ProjectListItem[];
  selectedId: string | null;
  onSelect: (projectId: string | null) => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim();
  // Фильтрация проектов по названию и шифру с fallback по раскладке клавиатуры.
  const filtered = filterWithLayoutFallback(
    items,
    q,
    (p, needle) =>
      p.name.toLowerCase().includes(needle) || (p.code ?? '').toLowerCase().includes(needle),
  );

  return (
    <div className="flex flex-col">
      <div className="px-1.5 pt-0.5 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={ui.common.searchPlaceholder}
            aria-label={ui.common.search}
            className="h-8 pl-8 text-[13px]"
            autoFocus
          />
        </div>
      </div>

      {/* Фиксированная высота зоны списка — окно поповера не прыгает при фильтрации;
          stopPropagation на wheel защищает прокрутку от блокировки scroll-lock родительского Dialog (#1264). */}
      <div
        onWheel={(event) => event.stopPropagation()}
        className="h-[232px] overflow-y-auto px-0.5"
      >
        {q === '' ? (
          <button
            type="button"
            onClick={() => onSelect(null)}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-accent',
              selectedId === null && 'bg-accent/70 font-medium',
            )}
          >
            <span className="flex-1 text-foreground">{ui.search.filters.anyProject}</span>
            {selectedId === null ? <Check className="size-3.5 text-primary" /> : null}
          </button>
        ) : null}

        {filtered.map((project) => (
          <button
            key={project.id}
            type="button"
            onClick={() => onSelect(project.id)}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-accent',
              project.id === selectedId && 'bg-accent/70',
            )}
          >
            <ProjectIdentityIcon color={project.color} className="size-5 shrink-0" />
            <span
              className="min-w-0 flex-1 truncate text-foreground"
              title={project.code ? `${project.code} — ${project.name}` : project.name}
            >
              {project.code ? (
                <span className="font-mono text-[11px] text-muted-foreground">{project.code}</span>
              ) : null}{' '}
              {project.name}
            </span>
            {project.id === selectedId ? (
              <Check className="size-3.5 shrink-0 text-primary" />
            ) : null}
          </button>
        ))}

        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-[13px] text-muted-foreground">
            {ui.filters.notFound}
          </div>
        ) : null}
      </div>
    </div>
  );
}
