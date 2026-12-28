import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ABSENCE_TYPES,
  ui,
  type DashboardCrossFilters,
  type DashboardGlobalFilterConfig,
  type ProcessType,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { automationKeys } from '../../api/automation-keys.js';
import { flattenDepartments, useDepartmentTreeManagement } from '../../api/departments-list.js';
import { useProjectGroups, useProjectsList } from '../../api/projects-list.js';
import { useActiveUsersList } from '../../api/users-list.js';
import { withoutPatronymic } from '../../lib/format.js';
import { useDashboardRuntime } from '../model/dashboard-runtime.js';
import { GlobalFilterChip, type GlobalFilterOption } from './dashboard-global-filter-chip.js';

/** Статические списки вариантов глобальных фильтров из централизованного i18n-словаря (I15). */
const STATIC_OPTIONS: Partial<Record<string, readonly GlobalFilterOption[]>> = {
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
 * Интерактивные выпадающие чипы глобальных фильтров шапки в режиме просмотра (#1466, #1939):
 * загружает справочники (отделы/проекты/портфели/сотрудники/типы задач) лениво, только если
 * соответствующее измерение добавлено автором отчёта в `document.globalFilters`, и передаёт
 * их в `GlobalFilterChip` с поиском, иконками/аватарами и однострочным отображением.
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
  const departmentsQuery = useDepartmentTreeManagement({ enabled: dims.has('departmentId') });
  const projectsQuery = useProjectsList({ enabled: dims.has('projectId') });
  const portfoliosQuery = useProjectGroups({ enabled: dims.has('portfolioId') });
  const usersQuery = useActiveUsersList({ enabled: dims.has('userId') });
  const taskTypesQuery = useQuery({
    queryKey: automationKeys.types('exclude', 'task'),
    queryFn: () => api<ProcessType[]>('/workflows/types?category=task'),
    staleTime: 60_000,
    enabled: dims.has('taskTypeId'),
  });

  const departmentOptions = useMemo<readonly GlobalFilterOption[]>(
    () =>
      flattenDepartments(departmentsQuery.data ?? [])
        .filter((d) => d.isActive)
        .map((d) => ({ value: d.id, label: d.name, depth: d.depth })),
    [departmentsQuery.data],
  );
  const projectOptions = useMemo<readonly GlobalFilterOption[]>(
    () =>
      (projectsQuery.data?.items ?? []).map((p) => ({
        value: p.id,
        label: p.name,
        code: p.code ?? null,
        color: p.color ?? null,
        searchText: p.code ?? undefined,
      })),
    [projectsQuery.data?.items],
  );
  const portfolioOptions = useMemo<readonly GlobalFilterOption[]>(
    () =>
      (Array.isArray(portfoliosQuery.data) ? portfoliosQuery.data : []).map((g) => ({
        value: g.id,
        label: g.name,
      })),
    [portfoliosQuery.data],
  );
  const userOptions = useMemo<readonly GlobalFilterOption[]>(
    () =>
      (usersQuery.data?.items ?? []).map((u) => ({
        value: u.id,
        label: u.displayName,
        chipLabel: withoutPatronymic(u.displayName),
        avatarUrl: u.avatarUrl ?? null,
        subtitle: u.positionName ?? null,
        searchText: u.positionName ?? undefined,
      })),
    [usersQuery.data?.items],
  );
  const taskTypeOptions = useMemo<readonly GlobalFilterOption[]>(
    () => (taskTypesQuery.data ?? []).map((t) => ({ value: t.id, label: t.name })),
    [taskTypesQuery.data],
  );

  if (visibleFilters.length === 0) return null;

  /** Возвращает опции и состояние загрузки/ошибки для указанного измерения фильтра. */
  function sourceFor(dim: DashboardGlobalFilterConfig['dimension']) {
    if (dim === 'departmentId') {
      return {
        options: departmentOptions,
        isLoading: departmentsQuery.isPending,
        isError: departmentsQuery.isError,
        onRetry: () => void departmentsQuery.refetch(),
      };
    }
    if (dim === 'projectId') {
      return {
        options: projectOptions,
        isLoading: projectsQuery.isPending,
        isError: projectsQuery.isError,
        onRetry: () => void projectsQuery.refetch(),
      };
    }
    if (dim === 'portfolioId') {
      return {
        options: portfolioOptions,
        isLoading: portfoliosQuery.isPending,
        isError: portfoliosQuery.isError,
        onRetry: () => void portfoliosQuery.refetch(),
      };
    }
    if (dim === 'userId') {
      return {
        options: userOptions,
        isLoading: usersQuery.isPending,
        isError: usersQuery.isError,
        onRetry: () => void usersQuery.refetch(),
      };
    }
    if (dim === 'taskTypeId') {
      return {
        options: taskTypeOptions,
        isLoading: taskTypesQuery.isPending,
        isError: taskTypesQuery.isError,
        onRetry: () => void taskTypesQuery.refetch(),
      };
    }
    return {
      options: STATIC_OPTIONS[dim] ?? [],
      isLoading: false,
      isError: false,
      onRetry: undefined,
    };
  }

  return (
    <>
      {visibleFilters.map((gf) => {
        const currentValue = (values as Record<string, string | undefined>)[gf.dimension];
        const source = sourceFor(gf.dimension);
        return (
          <GlobalFilterChip
            key={gf.id}
            config={gf}
            options={source.options}
            value={currentValue}
            isLoading={source.isLoading}
            isError={source.isError}
            onRetry={source.onRetry}
            onChange={(next) => onChange(gf.dimension, next)}
          />
        );
      })}
    </>
  );
}
