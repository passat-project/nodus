import { useMemo, useRef, useState } from 'react';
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
import { useAuthStore } from '../../../shared/auth-store.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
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

/**
 * Поповер дополнительных фильтров «Фильтры» в духе ClickUp + канона Nodus (#1259):
 * - единая стабильная шапка `h-8 text-[13px] font-medium` с фиксированным `size-4` слотом иконки
 *   (`SlidersHorizontal` ↔ `ArrowLeft` по opacity): заголовок не прыгает ни по шрифту, ни по X (`Δx = 0px`);
 * - минимальное движение интерфейса: для «Период» ширина не меняется (`w-[280px]`, плавно растёт
 *   только высота), а расширение до `w-[420px]` включается только для длинных названий «Проект».
 */
export function SearchFiltersPopover() {
  const isMobile = useIsMobile();
  const projectId = useSearchStore((state) => state.projectId);
  const setProjectId = useSearchStore((state) => state.setProjectId);
  const period = useSearchStore((state) => state.period);
  const setPeriod = useSearchStore((state) => state.setPeriod);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FilterView>('root');
  const contentRef = useRef<HTMLDivElement | null>(null);

  // Реактивная подписка на модули пользователя + ленивая загрузка списка проектов (#1264).
  const userModules = useAuthStore((state) => state.user?.modules);
  const hasProjects = projectsAvailable('search', userModules);
  const projects = useProjectsList({ enabled: hasProjects && (open || projectId !== null) });
  const projectItems = useMemo(() => projects.data?.items ?? [], [projects.data?.items]);
  const selectedProject = projectItems.find((item) => item.id === projectId);
  const periodLabel =
    PERIOD_OPTIONS.find(([value]) => value === period)?.[1] ?? ui.search.filters.anyPeriod;
  const activeCount = (hasProjects && projectId ? 1 : 0) + (period !== 'any' ? 1 : 0);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setView('root');
      focusComposerWhenFree('search:portal');
    }
  }

  /**
   * Удерживает фокус внутри открытого поповера после смены шага или исчезновения кнопки:
   * синхронный перевод + страховочный rAF не дают `document.activeElement` провалиться
   * в `document.body` и запустить кражу фокуса в `composer-focus.ts` (#1264).
   */
  function focusPopoverContent() {
    contentRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (contentRef.current && !contentRef.current.contains(document.activeElement)) {
        contentRef.current.focus({ preventScroll: true });
      }
    });
  }

  /** Возврат к корню фильтров с удержанием фокуса внутри поповера (без провала в document.body, #1264). */
  function returnToRoot() {
    setView('root');
    focusPopoverContent();
  }

  const headerTitle =
    view === 'project'
      ? ui.search.filters.project
      : view === 'period'
        ? ui.search.filters.period
        : ui.search.filters.button;

  const triggerButton = (
    <button
      type="button"
      data-testid="search-filters-trigger"
      aria-expanded={open}
      onClick={isMobile ? () => handleOpenChange(true) : undefined}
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
  );

  const panelBody = (
    <>
      <div className="mb-1 border-b border-border/50 pb-1">
        <div className="relative flex h-8 items-center">
          {view !== 'root' ? (
            <button
              type="button"
              onClick={returnToRoot}
              aria-label={ui.search.filters.back}
              className="absolute inset-0 cursor-pointer rounded-lg transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
          ) : null}
          <div className="pointer-events-none relative flex items-center gap-2.5 px-2.5 text-[13px] font-medium text-foreground">
            <span className="relative inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              <SlidersHorizontal
                aria-hidden
                className={cn(
                  'absolute size-3.5 transition-opacity duration-150',
                  view === 'root' ? 'opacity-100' : 'opacity-0',
                )}
              />
              <ArrowLeft
                aria-hidden
                className={cn(
                  'absolute size-3.5 transition-opacity duration-150',
                  view !== 'root' ? 'opacity-100' : 'opacity-0',
                )}
              />
            </span>
            <span>{headerTitle}</span>
          </div>
        </div>
      </div>

      <AnimatedPopoverBody viewKey={view}>
        {view === 'root' ? (
          <div className="flex flex-col gap-0.5">
            {hasProjects ? (
              <button
                type="button"
                onClick={() => {
                  contentRef.current?.focus({ preventScroll: true });
                  setView('project');
                }}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-accent',
                  isMobile ? 'min-h-12' : 'h-9',
                )}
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
              onClick={() => {
                setView('period');
                focusPopoverContent();
              }}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-accent',
                isMobile ? 'min-h-12' : 'h-9',
              )}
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
                  focusPopoverContent();
                }}
                className={cn(
                  'mt-1 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                  isMobile ? 'min-h-11' : 'h-8',
                )}
              >
                <RotateCcw className="size-3.5 shrink-0" aria-hidden />
                <span>{ui.search.filters.reset}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {view === 'project' ? (
          <SearchProjectFilterStep
            items={projectItems}
            selectedId={projectId}
            onSelect={(id) => {
              setProjectId(id);
              returnToRoot();
            }}
          />
        ) : null}

        {view === 'period' ? (
          <div className="flex flex-col gap-0.5">
            {PERIOD_OPTIONS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setPeriod(value);
                  returnToRoot();
                }}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-[13px] whitespace-nowrap transition-colors hover:bg-accent',
                  isMobile ? 'min-h-11' : 'h-8',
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
    </>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet
          open={open}
          onOpenChange={handleOpenChange}
          title={ui.mobile.sheet.searchFiltersTitle}
        >
          <div ref={contentRef} tabIndex={-1} className="p-2 focus:outline-none">
            {panelBody}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        tabIndex={-1}
        align="start"
        onEscapeKeyDown={(event) => {
          if (view !== 'root') {
            event.preventDefault();
            returnToRoot();
          }
        }}
        className={cn(
          'rounded-[14px] p-1.5 transition-[width] duration-200 ease-out focus:outline-none',
          view === 'project'
            ? 'w-[min(420px,calc(100vw-1.5rem))]'
            : 'w-[min(280px,calc(100vw-1.5rem))]',
        )}
      >
        {panelBody}
      </PopoverContent>
    </Popover>
  );
}
