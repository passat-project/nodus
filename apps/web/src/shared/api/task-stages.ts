import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import type { FilterGroup, TaskListMode, TaskStageWithCount } from '@nodus/contracts';

import { api } from '../api-client.js';

/** Параметры каталога стадий `GET /tasks/stages` (#438). */
export interface TaskStagesFilter {
  typeId?: string;
  mode?: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  projectId?: string;
  scope?: 'mine' | 'all';
  recentClosedDays?: number;
  /** Универсальное дерево условий (#1319) — паритет счётчиков колонок канбана. */
  filterTree?: FilterGroup | null;
  /** Идентификатор сохранённого фильтра (`viewId`, #1319). */
  viewId?: string;
}

/** Каталог стадий со счётчиками колонок (шапки канбанов, сводка страницы
 *  задач). Общий: потребители — задачи (страница, карточка) и проектная
 *  доска. Ключ совпадает с `tasksKeys.stages()` — общий префикс инвалидации. */
export const taskStagesKey = ['tasks', 'stages'] as const;

/** Нормализует перегрузку `(typeId?: string | TaskStagesFilter)` к объекту параметров. */
function normalizeFilter(input?: string | TaskStagesFilter): TaskStagesFilter {
  if (typeof input === 'string') return { typeId: input };
  return input ?? {};
}

/** URL запроса `/tasks/stages` с переданными параметрами. */
function stagesUrl(filter: TaskStagesFilter): string {
  const params = new URLSearchParams();
  if (filter.typeId) params.set('typeId', filter.typeId);
  if (filter.mode) params.set('mode', filter.mode);
  if (filter.role) params.set('role', filter.role);
  if (filter.projectId) params.set('projectId', filter.projectId);
  if (filter.scope) params.set('scope', filter.scope);
  if (filter.recentClosedDays) params.set('recentClosedDays', String(filter.recentClosedDays));
  if (filter.filterTree) params.set('filterTree', JSON.stringify(filter.filterTree));
  if (filter.viewId) params.set('viewId', filter.viewId);
  const qs = params.toString();
  return qs ? `/tasks/stages?${qs}` : '/tasks/stages';
}

/** Без параметров — статусы всех живых типов (счётчики по текущему пользователю);
 *  с `TaskStagesFilter` — точный срез под режим доски (`my_actions`/`all_mine`/`all`,
 *  роль, проект, тип, срез «Итог» за 14 дней). */
export function taskStagesOptions(input?: string | TaskStagesFilter) {
  const filter = normalizeFilter(input);
  const hasParams = Object.values(filter).some((v) => v !== undefined);
  return queryOptions({
    queryKey: hasParams
      ? typeof input === 'string'
        ? ([...taskStagesKey, input] as const)
        : ([...taskStagesKey, filter] as const)
      : taskStagesKey,
    queryFn: () => api<TaskStageWithCount[]>(stagesUrl(filter)),
    // Справочник + счётчики: 30с переживают быстрые переключения видов без лавины запросов.
    staleTime: 30_000,
  });
}

/** React Query хук каталога стадий со счётчиками.
 *  `keepPreviousData` удерживает предыдущие стадии/счётчики при смене режима
 *  (`Мои действия` / `Все мои` / `Все задачи`), чтобы метка просроченных и
 *  шапки колонок не мигали в пустоту до первого ответа на холодном кэше. */
export function useTaskStages(input?: string | TaskStagesFilter, options?: { enabled?: boolean }) {
  return useQuery({
    ...taskStagesOptions(input),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}
