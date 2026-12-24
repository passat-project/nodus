import { useMemo } from 'react';
import { ChevronDown, Filter, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  ABSENCE_TYPES,
  ui,
  type DashboardCrossFilters,
  type DashboardGlobalFilterConfig,
  type ProcessType,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../../api-client.js';
import { automationKeys } from '../../api/automation-keys.js';
import { useDepartmentsList } from '../../api/departments-list.js';
import { useProjectGroups, useProjectsList } from '../../api/projects-list.js';
import { useActiveUsersList } from '../../api/users-list.js';
import { useDashboardRuntime } from '../model/dashboard-runtime.js';

interface FilterOption {
  readonly value: string;
  readonly label: string;
}

/** Статические списки вариантов глобальных фильтров из централизованного i18n-словаря (I15). */
const STATIC_OPTIONS: Partial<Record<string, readonly FilterOption[]>> = {
  projectStatus: [
    { value: 'active', label: ui.projects.status.active },
    { value: 'completed', label: ui.projects.status.completed },
    { value: 'archived', label: ui.projects.status.archived },
  ],
  taskStatus: [
    { value: 'backlog', label: ui.tasks.stageStates.backlog },
    { value: 'active', label: ui.tasks.stageStates.active },
    { value: 'paused', label: ui.tasks.stageStates.paused },
    { value: 'done', label: ui.tasks.stageStates.done },
    { value: 'closed', label: ui.tasks.stageStates.closed },
  ],
  taskPriority: [
    { value: 'low', label: ui.tasks.priority.low },
    { value: 'normal', label: ui.tasks.priority.normal },
    { value: 'high', label: ui.tasks.priority.high },
    { value: 'urgent', label: ui.tasks.priority.urgent },
  ],
  letterDirection: [
    { value: 'incoming', label: ui.letters.tabs.incoming },
    { value: 'outgoing', label: ui.letters.tabs.outgoing },
  ],
  absenceType: Object.keys(ABSENCE_TYPES).map((key) => ({
    value: key,
    label: ui.absences.types[key as keyof typeof ui.absences.types] ?? key,
  })),
};

interface GlobalFilterViewChipsProps {
  globalFilters: readonly DashboardGlobalFilterConfig[];
  values: DashboardCrossFilters;
  onChange: (
    dimension: DashboardGlobalFilterConfig['dimension'],
    value: string | undefined,
  ) => void;
}

/**
 * Интерактивные выпадающие чипы глобальных фильтров шапки в режиме просмотра (#1466):
 * загружает справочники (отделы/проекты/портфели/сотрудники) лениво, только если
 * соответствующее измерение добавлено автором отчёта в `document.globalFilters`.
 */
export function GlobalFilterViewChips({
  globalFilters,
  values,
  onChange,
}: GlobalFilterViewChipsProps) {
  const { scopeContext } = useDashboardRuntime();
  // Исключаем дубль чипа, если это же измерение уже задано внешней рамкой/пикером полотна.
  const visibleFilters = useMemo(
    () =>
      globalFilters.filter(
        (gf) =>
          !(gf.dimension === 'portfolioId' && scopeContext?.kind === 'portfolio') &&
          !(gf.dimension === 'projectId' && scopeContext?.kind === 'project') &&
          !(
            (gf.dimension === 'userId' || gf.dimension === 'departmentId') &&
            scopeContext?.kind === 'personal'
          ),
      ),
    [globalFilters, scopeContext?.kind],
  );
  const dims = useMemo(() => new Set(visibleFilters.map((f) => f.dimension)), [visibleFilters]);
  const departments = useDepartmentsList({ enabled: dims.has('departmentId') });
  const projectsQuery = useProjectsList({ enabled: dims.has('projectId') });
  const portfoliosQuery = useProjectGroups({ enabled: dims.has('portfolioId') });
  const usersQuery = useActiveUsersList({ enabled: dims.has('userId') });
  const taskTypesQuery = useQuery({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
    staleTime: 60_000,
    enabled: dims.has('taskTypeId'),
  });
  const projects = projectsQuery.data?.items ?? [];
  const portfolios = Array.isArray(portfoliosQuery.data) ? portfoliosQuery.data : [];
  const users = usersQuery.data?.items ?? [];
  const taskTypes = taskTypesQuery.data ?? [];

  if (visibleFilters.length === 0) return null;

  const optionsFor = (dim: DashboardGlobalFilterConfig['dimension']): readonly FilterOption[] => {
    if (dim === 'departmentId') {
      return departments.map((d) => ({ value: d.id, label: d.name }));
    }
    if (dim === 'projectId') {
      return projects.map((p) => ({ value: p.id, label: p.name }));
    }
    if (dim === 'portfolioId') {
      return portfolios.map((g) => ({ value: g.id, label: g.name }));
    }
    if (dim === 'userId') {
      return users.map((u) => ({ value: u.id, label: u.displayName }));
    }
    if (dim === 'taskTypeId') {
      return taskTypes.map((t) => ({ value: t.id, label: t.name }));
    }
    return STATIC_OPTIONS[dim] ?? [];
  };

  return (
    <>
      {visibleFilters.map((gf) => {
        const currentValue = (values as Record<string, string | undefined>)[gf.dimension];
        const options = optionsFor(gf.dimension);
        const activeOption = currentValue
          ? options.find((opt) => opt.value === currentValue)
          : undefined;

        return (
          <div key={gf.id} className="inline-flex items-center">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    currentValue
                      ? 'border-primary/40 bg-primary/10 text-foreground'
                      : 'border-border/80 bg-card text-foreground hover:bg-accent/60',
                  )}
                >
                  <Filter className="size-3 shrink-0 text-muted-foreground" />
                  <span className="text-muted-foreground">{gf.label}:</span>
                  <span className="max-w-[140px] truncate font-medium">
                    {activeOption?.label ?? ui.reports.filters.allValues}
                  </span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-72 w-56 overflow-y-auto">
                <DropdownMenuRadioGroup
                  value={currentValue ?? '__all__'}
                  onValueChange={(next) =>
                    onChange(gf.dimension, next === '__all__' ? undefined : next)
                  }
                >
                  <DropdownMenuRadioItem value="__all__">
                    {ui.reports.filters.allValues}
                  </DropdownMenuRadioItem>
                  {options.map((opt) => (
                    <DropdownMenuRadioItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {currentValue ? (
              <button
                type="button"
                aria-label={ui.home.dashboard.clearFilter}
                onClick={() => onChange(gf.dimension, undefined)}
                className="-ml-1 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
