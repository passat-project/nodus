import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import type { TaskListMode } from '@nodus/contracts';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { MyTaskRole } from '../components/task-mode-switch.js';
import { parseTasksUrlState } from '../lib/tasks-url-state.js';
import { isTasksPathname } from '../lib/use-tasks-url-sync.js';
import { TasksSection } from './tasks-section.js';

/** Задачи (#438, #1925, #1970): единый селект роли «Все мои ▾» (Делаю / Поручил /
 *  Помогаю / Наблюдаю) + селект типа «Все типы ▾» слева от поиска + пресеты
 *  «Все доступные» и «Ждут моего решения» в строке поиска. Тип, роль, поиск и
 *  активные фильтры синхронизируются с URL и переживают «Канбан ↔ Список» и F5. */
export function TasksPage({
  isActiveTab = true,
  mobileOverlayHost,
}: {
  /** Активна ли вкладка «Задачи» в мобильном пейджере «Задачи и проекты» (#1283). */
  isActiveTab?: boolean;
  /** Неподвижный слой поверх пейджера для «Фильтров» и FAB `+`. */
  mobileOverlayHost?: HTMLElement | null;
} = {}) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  // Синхронизируемся с URL только пока активен маршрут задач и активна вкладка пейджера (#1466, #1970).
  const isTasksRoute = isTasksPathname(pathname, isMobile);
  const urlSyncEnabled = isActiveTab && isTasksRoute;
  const urlSyncEnabledRef = useRef(urlSyncEnabled);
  urlSyncEnabledRef.current = urlSyncEnabled;
  // Защита от лишнего `navigate` в cleanup дочерних хуков (например, `useTaskJournalScope`),
  // когда `TasksPage` размонтируется при уходе на другой раздел (#1994).
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // На мобильном всегда открываем одноколоночный список карточек (без канбана, #1283).
  const view = isMobile ? 'list' : search.view === 'list' ? 'list' : 'kanban';
  // Выбранные режим («Все доступные»), тип и роль читаются из URL и синхронизируются обратно (`replace: true`),
  // чтобы переживать переключение «Канбан ↔ Список» и F5 (#1925, #1962, #1970, #1994).
  const urlState = useMemo(
    () => (urlSyncEnabled ? parseTasksUrlState(search) : null),
    [search, urlSyncEnabled],
  );
  const [prevUrlMode, setPrevUrlMode] = useState<TaskListMode | undefined>(urlState?.mode);
  const [mode, setMode] = useState<TaskListMode>(urlState?.mode ?? 'all_mine');
  if (urlState && prevUrlMode !== urlState.mode) {
    setPrevUrlMode(urlState.mode);
    setMode(urlState.mode ?? 'all_mine');
  }
  const [prevUrlRole, setPrevUrlRole] = useState<MyTaskRole | undefined>(urlState?.role);
  const [role, setRole] = useState<MyTaskRole | undefined>(urlState?.role);
  if (urlState && prevUrlRole !== urlState.role) {
    setPrevUrlRole(urlState.role);
    setRole(urlState.role);
  }
  const [prevUrlTypeId, setPrevUrlTypeId] = useState<string | undefined>(urlState?.typeId);
  const [selectedTypeId, setSelectedTypeId] = useState<string | undefined>(urlState?.typeId);
  if (urlState && prevUrlTypeId !== urlState.typeId) {
    setPrevUrlTypeId(urlState.typeId);
    setSelectedTypeId(urlState.typeId);
  }

  /** Обновляет режим выборки («Все мои» / «Все доступные») и синхронизирует `?mode=all` в URL (#1994). */
  const handleChangeMode = useCallback(
    (next: TaskListMode) => {
      setMode(next);
      if (!isMountedRef.current || !urlSyncEnabledRef.current) return;
      void navigate({
        to: '.',
        search: (prev) => ({
          ...(prev as Record<string, unknown>),
          mode: next === 'all' ? 'all' : undefined,
        }),
        replace: true,
      });
    },
    [navigate],
  );

  /** Обновляет выбранную роль в состоянии и синхронизирует `?role=` в URL (#1970). */
  const handleChangeRole = useCallback(
    (next: MyTaskRole | undefined) => {
      setRole(next);
      if (!isMountedRef.current || !urlSyncEnabledRef.current) return;
      void navigate({
        to: '.',
        search: (prev) => ({ ...(prev as Record<string, unknown>), role: next }),
        replace: true,
      });
    },
    [navigate],
  );

  /** Обновляет выбранный тип задач и синхронизирует `?type=` в URL (с очисткой per-type фильтров, #1970). */
  const handleChangeTypeId = useCallback(
    (next: string | undefined) => {
      setSelectedTypeId(next);
      if (!urlSyncEnabledRef.current) return;
      void navigate({
        to: '.',
        search: (prev) => ({
          ...(prev as Record<string, unknown>),
          type: next,
          f: undefined,
          preset: undefined,
          viewId: undefined,
          ft: undefined,
        }),
        replace: true,
      });
    },
    [navigate],
  );

  return (
    <div className="relative flex h-full flex-col">
      {/* key по виду: у каждого представления — своя память колонок и сохранённых видов (`viewKey`),
          а поиск, роль, тип и применённые фильтры переживают переключение через URL (#1925, #1970). */}
      <TasksSection
        key={view}
        view={view}
        mode={mode}
        role={role}
        selectedTypeId={selectedTypeId}
        initialSearch={urlSyncEnabled ? search : undefined}
        urlSyncEnabled={urlSyncEnabled}
        onChangeMode={handleChangeMode}
        onChangeRole={handleChangeRole}
        onChangeTypeId={handleChangeTypeId}
        isActiveTab={isActiveTab}
        mobileOverlayHost={mobileOverlayHost}
      />
    </div>
  );
}
