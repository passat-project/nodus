import { useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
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

import { kbAvailable, useKbSpacesList } from '../../../shared/api/kb-spaces-list.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../shared/api/projects-list.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { SEARCH_TYPE_ORDER } from '../lib/search-labels.js';
import { useSearchStore, type SearchPeriod } from '../model/search-store.js';
import {
  ChipButton,
  KbSpacesChecklist,
  RailSection,
  SourceCheckbox,
} from './search-filter-controls.js';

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
 * Левая сворачиваемая панель фильтров «Где искать» внутри окна `Ctrl+K` (#1253):
 * - точечные селекторы Zustand (не перерендеривается на каждый символ `query`);
 * - чекбоксы (`role="checkbox"`) всех 6 источников с живыми фасетами;
 * - вложенный список корпоративных и проектных Баз знаний (`spaceIds`) под «Базой знаний»;
 * - выбор проекта, периода (сегодня / неделя / месяц / квартал / год) и сортировки.
 */
export function SearchFilterRail({ facets }: { facets: SearchFacetsValue['types'] }) {
  const types = useSearchStore((state) => state.types);
  const toggleType = useSearchStore((state) => state.toggleType);
  const clearTypes = useSearchStore((state) => state.clearTypes);
  const spaceIds = useSearchStore((state) => state.spaceIds);
  const toggleSpaceId = useSearchStore((state) => state.toggleSpaceId);
  const projectId = useSearchStore((state) => state.projectId);
  const setProjectId = useSearchStore((state) => state.setProjectId);
  const period = useSearchStore((state) => state.period);
  const setPeriod = useSearchStore((state) => state.setPeriod);
  const sort = useSearchStore((state) => state.sort);
  const setSort = useSearchStore((state) => state.setSort);
  const resetFilters = useSearchStore((state) => state.resetFilters);

  const [spacesExpanded, setSpacesExpanded] = useState(true);
  const hasProjects = projectsAvailable();
  const hasKb = kbAvailable();
  const projects = useProjectsList({ enabled: hasProjects });
  const kbSpacesQuery = useKbSpacesList({ enabled: hasKb });
  const kbSpaces = kbSpacesQuery.data?.items ?? [];

  const hasFacets = Object.keys(facets).length > 0;
  const facetTotal = Object.values(facets).reduce((sum, value) => sum + value, 0);
  const kbEnabledInFilter = types.length === 0 || types.includes('kb_page');
  const showKbSpaces = hasKb && kbEnabledInFilter && kbSpaces.length > 0;
  const filtersActive =
    types.length > 0 ||
    spaceIds.length > 0 ||
    projectId !== null ||
    period !== 'any' ||
    sort !== 'relevance';

  return (
    <aside
      aria-label={ui.search.filters.panel}
      className="flex w-[238px] shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-border/70 bg-muted/20 p-2.5 xl:w-[252px]"
    >
      <RailSection title={ui.search.filters.whereToSearch}>
        <button
          type="button"
          onClick={clearTypes}
          aria-pressed={types.length === 0 && spaceIds.length === 0}
          className={cn(
            'mb-0.5 flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors',
            types.length === 0 && spaceIds.length === 0
              ? 'bg-accent font-medium text-accent-foreground'
              : 'text-foreground hover:bg-accent/60',
          )}
        >
          <span className="min-w-0 flex-1 truncate">{ui.search.filters.allTypes}</span>
          {hasFacets ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
              {facetTotal}
            </span>
          ) : null}
        </button>

        {SEARCH_TYPE_ORDER.map((type) => {
          const isKb = type === 'kb_page';
          return (
            <div key={type} className="flex flex-col">
              <div className="flex items-center">
                <SourceCheckbox
                  type={type}
                  checked={types.includes(type)}
                  count={hasFacets ? (facets[type] ?? 0) : undefined}
                  empty={hasFacets && (facets[type] ?? 0) === 0}
                  onToggle={() => toggleType(type)}
                />
                {isKb && showKbSpaces ? (
                  <button
                    type="button"
                    aria-label={ui.search.filters.kbSpaces}
                    aria-expanded={spacesExpanded}
                    onClick={() => setSpacesExpanded((prev) => !prev)}
                    className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {spacesExpanded ? (
                      <ChevronDown className="size-3.5" aria-hidden />
                    ) : (
                      <ChevronRight className="size-3.5" aria-hidden />
                    )}
                  </button>
                ) : null}
              </div>

              {isKb && showKbSpaces && spacesExpanded ? (
                <KbSpacesChecklist
                  spaces={kbSpaces}
                  selectedIds={spaceIds}
                  onToggle={toggleSpaceId}
                />
              ) : null}
            </div>
          );
        })}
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

      <RailSection title={ui.search.filters.sort}>
        <div className="grid grid-cols-2 gap-1">
          <ChipButton active={sort === 'relevance'} onClick={() => setSort('relevance')}>
            {ui.search.filters.relevance}
          </ChipButton>
          <ChipButton active={sort === 'newest'} onClick={() => setSort('newest')}>
            {ui.search.filters.newest}
          </ChipButton>
        </div>
      </RailSection>

      {filtersActive ? (
        <button
          type="button"
          onClick={resetFilters}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          <RotateCcw className="size-3.5 shrink-0" aria-hidden />
          <span>{ui.search.filters.reset}</span>
        </button>
      ) : null}
    </aside>
  );
}
