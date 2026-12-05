import { RotateCcw } from 'lucide-react';
import type { SearchFacets as SearchFacetsValue } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../shared/api/projects-list.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { SEARCH_TYPE_ORDER } from '../lib/search-labels.js';
import { useSearchStore, type SearchPeriod } from '../model/search-store.js';
import { ChipButton, RailSection, SourceCheckbox } from './search-filter-controls.js';

const ALL = '__all__';

const PERIOD_OPTIONS: readonly [SearchPeriod, string][] = [
  ['any', ui.search.filters.anyPeriod],
  ['day', ui.search.filters.day],
  ['week', ui.search.filters.week],
  ['month', ui.search.filters.month],
  ['quarter', ui.search.filters.quarter],
  ['year', ui.search.filters.year],
];

/**
 * Постоянная левая панель фильтров «Где искать» внутри окна `Ctrl+K` (#1253, #1259):
 * - точечные селекторы Zustand (не перерендеривается на каждый символ `query`);
 * - чекбоксы (`role="checkbox"`) всех 6 источников с живыми фасетами;
 * - выбор проекта, периода (сегодня / неделя / месяц / квартал / год) и одноколоночная
 *   сортировка полной ширины без обрезания подписей контролов.
 */
export function SearchFilterRail({ facets }: { facets: SearchFacetsValue['types'] }) {
  const types = useSearchStore((state) => state.types);
  const toggleType = useSearchStore((state) => state.toggleType);
  const clearTypes = useSearchStore((state) => state.clearTypes);
  const projectId = useSearchStore((state) => state.projectId);
  const setProjectId = useSearchStore((state) => state.setProjectId);
  const period = useSearchStore((state) => state.period);
  const setPeriod = useSearchStore((state) => state.setPeriod);
  const sort = useSearchStore((state) => state.sort);
  const setSort = useSearchStore((state) => state.setSort);
  const resetFilters = useSearchStore((state) => state.resetFilters);

  const hasProjects = projectsAvailable();
  const projects = useProjectsList({ enabled: hasProjects });

  const hasFacets = Object.keys(facets).length > 0;
  const facetTotal = Object.values(facets).reduce((sum, value) => sum + value, 0);
  const filtersActive =
    types.length > 0 || projectId !== null || period !== 'any' || sort !== 'relevance';

  return (
    <aside
      aria-label={ui.search.filters.panel}
      className="flex w-[252px] shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-border/70 bg-muted/20 px-2.5 py-2 xl:w-[264px]"
    >
      <RailSection title={ui.search.filters.whereToSearch}>
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={clearTypes}
            aria-pressed={types.length === 0}
            className={cn(
              'flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors',
              types.length === 0
                ? 'bg-accent font-medium text-accent-foreground'
                : 'text-foreground hover:bg-accent/60',
            )}
          >
            <span className="flex-1 whitespace-nowrap">{ui.search.filters.allTypes}</span>
            {hasFacets ? (
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {facetTotal}
              </span>
            ) : null}
          </button>

          {SEARCH_TYPE_ORDER.map((type) => (
            <SourceCheckbox
              key={type}
              type={type}
              checked={types.includes(type)}
              count={hasFacets ? (facets[type] ?? 0) : undefined}
              empty={hasFacets && (facets[type] ?? 0) === 0}
              onToggle={() => toggleType(type)}
            />
          ))}
        </div>
      </RailSection>

      {hasProjects ? (
        <RailSection title={ui.search.filters.project}>
          <Select
            value={projectId ?? ALL}
            onValueChange={(value) => setProjectId(value === ALL ? null : value)}
            onOpenChange={(next) => {
              if (!next) focusComposerWhenFree('search:portal');
            }}
          >
            <SelectTrigger
              className="h-8 w-full min-w-0 bg-card text-[13px]"
              aria-label={ui.search.filters.project}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              <SelectItem value={ALL}>{ui.search.filters.anyProject}</SelectItem>
              {(projects.data?.items ?? []).map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </RailSection>
      ) : null}

      <RailSection title={ui.search.filters.period}>
        <div className="grid grid-cols-2 gap-1">
          {PERIOD_OPTIONS.map(([value, label]) => (
            <ChipButton key={value} active={period === value} onClick={() => setPeriod(value)}>
              {label}
            </ChipButton>
          ))}
        </div>
      </RailSection>

      {/* Одноколоночный список полной ширины: «По совпадению» и «Сначала новые» никогда не обрезаются */}
      <RailSection title={ui.search.filters.sort}>
        <div className="flex flex-col gap-0.5">
          <ChipButton
            align="left"
            active={sort === 'relevance'}
            onClick={() => setSort('relevance')}
          >
            {ui.search.filters.relevance}
          </ChipButton>
          <ChipButton align="left" active={sort === 'newest'} onClick={() => setSort('newest')}>
            {ui.search.filters.newest}
          </ChipButton>
        </div>
      </RailSection>

      {filtersActive ? (
        <button
          type="button"
          onClick={resetFilters}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          <RotateCcw className="size-3.5 shrink-0" aria-hidden />
          <span>{ui.search.filters.reset}</span>
        </button>
      ) : null}
    </aside>
  );
}
