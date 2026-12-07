import { useState } from 'react';
import { ArrowLeft, Check, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../shared/api/projects-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { SEARCH_TYPE_ORDER, searchTypeLabel } from '../lib/search-labels.js';
import { useSearchStore, type SearchPeriod } from '../model/search-store.js';
import { SearchProjectFilterStep } from './search-filters-project.js';

const periods: readonly SearchPeriod[] = ['any', 'day', 'week', 'month', 'quarter', 'year'];
const row =
  'flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-sm active:bg-accent';

export function MobileSearchRefine() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<'root' | 'project' | 'period'>('root');
  const state = useSearchStore();
  const hasProjects = projectsAvailable(
    'search',
    useAuthStore((s) => s.user?.modules),
  );
  const projects = useProjectsList({ enabled: open && hasProjects });
  const selected =
    state.types.length +
    Number(hasProjects && !!state.projectId) +
    Number(state.period !== 'any') +
    Number(state.sort !== 'relevance');
  const labels = ui.search.filters;
  const title =
    page === 'project'
      ? labels.project
      : page === 'period'
        ? labels.period
        : ui.mobile.search.refine;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setPage('root');
  };
  return (
    <>
      <button
        type="button"
        aria-label={ui.mobile.search.refine}
        aria-expanded={open}
        onClick={() => changeOpen(true)}
        className={cn(
          'relative grid size-11 shrink-0 place-items-center rounded-xl',
          selected ? 'text-primary' : 'text-muted-foreground',
        )}
      >
        <SlidersHorizontal className="size-5" aria-hidden />
        {selected > 0 && (
          <CountBadge
            count={selected}
            tone="primary"
            size="xs"
            className="absolute top-0.5 right-0"
          />
        )}
      </button>
      <AdaptiveSheet
        open={open}
        onOpenChange={changeOpen}
        title={title}
        footer={
          <button
            type="button"
            className="min-h-11 w-full rounded-xl bg-muted text-sm font-medium"
            onClick={() => changeOpen(false)}
          >
            {ui.common.close}
          </button>
        }
      >
        <div className="p-3">
          {page !== 'root' && (
            <button type="button" className={row} onClick={() => setPage('root')}>
              <span className="inline-flex items-center gap-2">
                <ArrowLeft className="size-4" />
                {labels.back}
              </span>
            </button>
          )}
          {page === 'project' && (
            <SearchProjectFilterStep
              items={projects.data?.items ?? []}
              selectedId={state.projectId}
              onSelect={(id) => {
                state.setProjectId(id);
                setPage('root');
              }}
            />
          )}
          {page === 'period' &&
            periods.map((p) => (
              <button
                type="button"
                key={p}
                className={row}
                onClick={() => {
                  state.setPeriod(p);
                  setPage('root');
                }}
              >
                {p === 'any' ? labels.anyPeriod : labels[p]}
                {p === state.period && <Check className="size-4 text-primary" />}
              </button>
            ))}
          {page === 'root' && (
            <>
              <p className="mb-1 px-3 text-xs font-semibold text-muted-foreground">
                {ui.mobile.search.sources}
              </p>
              <div className="grid grid-cols-2 gap-1">
                {SEARCH_TYPE_ORDER.map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={state.types.includes(type)}
                    className={cn(row, state.types.includes(type) && 'bg-accent')}
                    onClick={() => state.toggleType(type)}
                  >
                    {searchTypeLabel(type)}
                    {state.types.includes(type) && (
                      <Check className="size-4 shrink-0 text-primary" />
                    )}
                  </button>
                ))}
              </div>
              {hasProjects && (
                <button type="button" className={row} onClick={() => setPage('project')}>
                  <span className="shrink-0">{labels.project}</span>
                  <span className="ml-auto min-w-0 truncate text-muted-foreground">
                    {projects.data?.items.find((p) => p.id === state.projectId)?.name ??
                      labels.anyProject}
                  </span>
                  <ChevronRight className="size-4 shrink-0" />
                </button>
              )}
              <button type="button" className={row} onClick={() => setPage('period')}>
                <span className="shrink-0">{labels.period}</span>
                <span className="ml-auto min-w-0 truncate text-muted-foreground">
                  {state.period === 'any' ? labels.anyPeriod : labels[state.period]}
                </span>
                <ChevronRight className="size-4 shrink-0" />
              </button>
              <div className="grid grid-cols-2 gap-1">
                {(['relevance', 'newest'] as const).map((s) => (
                  <button
                    type="button"
                    key={s}
                    aria-pressed={state.sort === s}
                    className={cn(row, state.sort === s && 'bg-accent')}
                    onClick={() => state.setSort(s)}
                  >
                    {labels[s]}
                  </button>
                ))}
              </div>
              {selected > 0 && (
                <button
                  type="button"
                  className={cn(row, 'text-primary')}
                  onClick={state.resetFilters}
                >
                  {labels.reset}
                </button>
              )}
            </>
          )}
        </div>
      </AdaptiveSheet>
    </>
  );
}
