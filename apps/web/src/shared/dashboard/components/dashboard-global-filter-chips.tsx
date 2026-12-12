import { useMemo } from 'react';
import { ChevronDown, Filter, X } from 'lucide-react';
import {
  ABSENCE_TYPES,
  ui,
  type DashboardCrossFilters,
  type DashboardGlobalFilterConfig,
} from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useDepartmentsList } from '../../api/departments-list.js';
import { useProjectGroups, useProjectsList } from '../../api/projects-list.js';
import { useActiveUsersList } from '../../api/users-list.js';

interface FilterOption {
  readonly value: string;
  readonly label: string;
}

const STATIC_OPTIONS: Partial<Record<string, readonly FilterOption[]>> = {
  projectStatus: [
    { value: 'active', label: 'В работе' },
    { value: 'completed', label: 'Завершены' },
    { value: 'archived', label: 'В архиве' },
  ],
  taskStatus: [
    { value: 'backlog', label: 'Ожидает' },
    { value: 'active', label: 'В работе' },
    { value: 'paused', label: 'На паузе' },
    { value: 'done', label: 'Готово' },
    { value: 'closed', label: 'Закрыто' },
  ],
  taskPriority: [
    { value: 'low', label: 'Низкий' },
    { value: 'normal', label: 'Обычный' },
    { value: 'high', label: 'Высокий' },
    { value: 'urgent', label: 'Срочный' },
  ],
  letterDirection: [
    { value: 'incoming', label: 'Входящие' },
    { value: 'outgoing', label: 'Исходящие' },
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
  const dims = useMemo(() => new Set(globalFilters.map((f) => f.dimension)), [globalFilters]);
  const departments = useDepartmentsList({ enabled: dims.has('departmentId') });
  const projectsQuery = useProjectsList({ enabled: dims.has('projectId') });
  const portfoliosQuery = useProjectGroups({ enabled: dims.has('portfolioId') });
  const usersQuery = useActiveUsersList({ enabled: dims.has('userId') });
  const projects = projectsQuery.data?.items ?? [];
  const portfolios = Array.isArray(portfoliosQuery.data) ? portfoliosQuery.data : [];
  const users = usersQuery.data?.items ?? [];

  if (globalFilters.length === 0) return null;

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
    return STATIC_OPTIONS[dim] ?? [];
  };

  return (
    <>
      {globalFilters.map((gf) => {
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
