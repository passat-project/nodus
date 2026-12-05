import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronRight,
  FolderKanban,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../shared/api/projects-list.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { AnimatedPopoverBody } from '../../../shared/ui/animated-popover-body.js';
import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';
import { useSearchStore, type SearchPeriod } from '../model/search-store.js';
import { SearchProjectFilterStep } from './search-filters-project.js';

type FilterView = 'root' | 'project' | 'period';

const PERIOD_OPTIONS: readonly [SearchPeriod, string][] = [
  ['any', ui.search.filters.anyPeriod],
  ['day', ui.search.filters.day],
  ['week', ui.search.filters.week],
  ['month', ui.search.filters.month],
  ['quarter', ui.search.filters.quarter],
  ['year', ui.search.filters.year],
];

/** Шапка вложенного шага поповера со стрелкой возврата (`onBack`). */
function FilterSubHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-1.5 px-1.5 pt-0.5 pb-1.5">
      <button
        type="button"
        onClick={onBack}
        aria-label={ui.search.filters.back}
        className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
      </button>
      <span className="text-[13px] font-medium text-foreground">{title}</span>
    </div>
  );
}

/**
 * Поповер дополнительных фильтров «Фильтры» в духе ClickUp + канона Nodus `SectionLink/onBack` (#1259):
 * - корень: строки «Проект ›» и «Период ›» со сводкой выбранного значения;
 * - плавное расширение ширины и высоты (`transition-[width]` + `AnimatedPopoverBody`) для КАЖДОГО
 *   вложенного шага («Проект» и «Период») без резкого мерцания.
 */
export function SearchFiltersPopover() {
  const projectId = useSearchStore((state) => state.projectId);
  const setProjectId = useSearchStore((state) => state.setProjectId);
  const period = useSearchStore((state) => state.period);
  const setPeriod = useSearchStore((state) => state.setPeriod);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FilterView>('root');

  const hasProjects = projectsAvailable();
  const projects = useProjectsList({ enabled: hasProjects });
  const projectItems = useMemo(() => projects.data?.items ?? [], [projects.data?.items]);
  const selectedProject = projectItems.find((item) => item.id === projectId);
  const periodLabel =
    PERIOD_OPTIONS.find(([value]) => value === period)?.[1] ?? ui.search.filters.anyPeriod;
  const activeCount = (projectId ? 1 : 0) + (period !== 'any' ? 1 : 0);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setView('root');
      focusComposerWhenFree('search:portal');
    }
  }

  const popoverWidth =
    view === 'project' ? 'w-[380px]' : view === 'period' ? 'w-[300px]' : 'w-[280px]';

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="search-filters-trigger"
          aria-expanded={open}
          className={cn(
            'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors',
            activeCount > 0 || open
              ? 'border-primary/45 bg-primary/10 text-primary'
              : 'border-border/80 bg-transparent text-muted-foreground hover:border-input hover:bg-accent/50 hover:text-foreground',
          )}
        >
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
          <span>{ui.search.filters.button}</span>
          {activeCount > 0 ? (
            <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary/18 font-mono text-[10px] font-semibold text-primary tabular-nums">
              {activeCount}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        onEscapeKeyDown={(event) => {
          if (view !== 'root') {
            event.preventDefault();
            setView('root');
          }
        }}
        className={cn(
          'rounded-[14px] p-1.5 transition-[width] duration-200 ease-out',
          popoverWidth,
        )}
      >
        <AnimatedPopoverBody viewKey={view} direction={view === 'root' ? 'back' : 'forward'}>
          {view === 'root' ? (
            <div className="flex flex-col gap-0.5">
              <div className="px-2.5 py-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                {ui.search.filters.button}
              </div>

              {hasProjects ? (
                <button
                  type="button"
                  onClick={() => setView('project')}
                  className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-accent"
                >
                  <FolderKanban className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="shrink-0 text-foreground">{ui.search.filters.project}</span>
                  <span
                    className="ml-auto flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground"
                    title={
                      selectedProject
                        ? selectedProject.code
                          ? `${selectedProject.code} — ${selectedProject.name}`
                          : selectedProject.name
                        : undefined
                    }
                  >
                    {selectedProject ? (
                      <ProjectIdentityIcon
                        color={selectedProject.color}
                        className="size-3.5 shrink-0"
                      />
                    ) : null}
                    <span className="max-w-[120px] truncate">
                      {selectedProject
                        ? (selectedProject.code ?? selectedProject.name)
                        : ui.search.filters.anyProject}
                    </span>
                    <ChevronRight className="size-3.5 shrink-0 opacity-70" aria-hidden />
                  </span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => setView('period')}
                className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-accent"
              >
                <Calendar className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="shrink-0 text-foreground">{ui.search.filters.period}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1 text-[12px] whitespace-nowrap text-muted-foreground">
                  <span>{periodLabel}</span>
                  <ChevronRight className="size-3.5 shrink-0 opacity-70" aria-hidden />
                </span>
              </button>

              {activeCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setProjectId(null);
                    setPeriod('any');
                  }}
                  className="mt-1 flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <RotateCcw className="size-3.5 shrink-0" aria-hidden />
                  <span>{ui.search.filters.reset}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {view === 'project' ? (
            <div className="flex flex-col">
              <FilterSubHeader title={ui.search.filters.project} onBack={() => setView('root')} />
              <SearchProjectFilterStep
                items={projectItems}
                selectedId={projectId}
                onSelect={(id) => {
                  setProjectId(id);
                  setView('root');
                }}
              />
            </div>
          ) : null}

          {view === 'period' ? (
            <div className="flex flex-col gap-0.5">
              <FilterSubHeader title={ui.search.filters.period} onBack={() => setView('root')} />
              {PERIOD_OPTIONS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setPeriod(value);
                    setView('root');
                  }}
                  className={cn(
                    'flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[13px] whitespace-nowrap transition-colors hover:bg-accent',
                    period === value && 'bg-accent/70 font-medium text-foreground',
                  )}
                >
                  <span className="flex-1">{label}</span>
                  {period === value ? <Check className="size-3.5 text-primary" /> : null}
                </button>
              ))}
            </div>
          ) : null}
        </AnimatedPopoverBody>
      </PopoverContent>
    </Popover>
  );
}
