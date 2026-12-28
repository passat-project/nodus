import { useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';

import { ProjectsPage } from '../features/projects/pages/projects-page.js';
import { TasksPage } from '../features/tasks/pages/tasks-page.js';
import { ModuleAccessMatrix } from '../shared/access/module-access-matrix.js';
import { useModuleEnabled } from '../shared/api/module-available.js';
import { useProjectCounters } from '../shared/api/projects-counters.js';
import { useTaskCounters } from '../shared/api/tasks-counters.js';
import { useIsMobile } from '../shared/lib/use-mobile.js';
import { MobileTabPager, type MobileTabItem } from '../shared/ui/entity-card/mobile-tab-pager.js';
import { NotFoundScreen } from './shell/system-screens.js';

type TasksProjectsTab = 'tasks' | 'projects';

/**
 * Единый мобильный пейджер «Задачи и проекты» (`< 768px`, #1283):
 * - объединяет вкладки «Задачи» и «Проекты» на том же 60fps `MobileTabPager`,
 *   что в Письмах и Чатах (композиция в слое `app/`, соблюдая I6);
 * - кнопки «Фильтры» и FAB `+` порталятся в неподвижный `overlayHost` поверх пейджера,
 *   поэтому при свайпе Задачи ↔ Проекты они стоят на месте и не мерцают.
 */
function MobileTasksProjectsPager({
  initialTab,
  routePath,
}: {
  initialTab: TasksProjectsTab;
  routePath: '/tasks' | '/projects';
}) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { mobileTab?: unknown };
  const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
  const { data: taskCounters } = useTaskCounters();
  const { data: projectCounters } = useProjectCounters();

  const active: TasksProjectsTab =
    search.mobileTab === 'projects'
      ? 'projects'
      : search.mobileTab === 'tasks'
        ? 'tasks'
        : initialTab;

  const tabs = useMemo<MobileTabItem[]>(
    () => [
      { id: 'tasks', label: ui.nav.tasks, unread: taskCounters?.buckets },
      { id: 'projects', label: ui.nav.projects, unread: projectCounters?.buckets },
    ],
    [taskCounters?.buckets, projectCounters?.buckets],
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <MobileTabPager
        label={ui.mobile.nav.tasksAndProjects}
        tabs={tabs}
        activeId={active}
        onTabChange={(tabId) => {
          if (tabId !== 'tasks' && tabId !== 'projects') return;
          void navigate({
            to: routePath,
            search: (prev) => ({
              ...prev,
              mobileTab: tabId === initialTab ? undefined : tabId,
            }),
            replace: true,
          });
        }}
        renderPanel={(tabId) =>
          tabId === 'projects' ? (
            <ProjectsPage isActiveTab={active === 'projects'} mobileOverlayHost={overlayHost} />
          ) : (
            <TasksPage isActiveTab={active === 'tasks'} mobileOverlayHost={overlayHost} />
          )
        }
      />
      {/* Неподвижный слой для «Фильтров» и FAB `+` поверх трансформируемых панелей */}
      <div
        ref={setOverlayHost}
        data-tasks-projects-overlay=""
        className="pointer-events-none absolute inset-0 z-30"
      />
    </div>
  );
}

/** Страница `/tasks`: на десктопе — канонический журнал задач (или вкладка «Права доступа»), на телефоне — «Задачи и проекты». */
export function TasksRoute() {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as { tab?: unknown };
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const projectsEnabled = useModuleEnabled('projects', 'projects');
  if (!tasksEnabled) return <NotFoundScreen />;
  if (search.tab === 'access') return <ModuleAccessMatrix module="tasks" />;
  if (!isMobile || !projectsEnabled) return <TasksPage />;
  return <MobileTasksProjectsPager initialTab="tasks" routePath="/tasks" />;
}

/** Страница `/projects`: на десктопе — журнал проектов (или вкладка «Права доступа»), на телефоне — те же «Задачи и проекты» с активной вкладкой «Проекты». */
export function ProjectsRoute() {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as { tab?: unknown };
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const projectsEnabled = useModuleEnabled('projects', 'projects');
  if (!projectsEnabled) return <NotFoundScreen />;
  if (search.tab === 'access') return <ModuleAccessMatrix module="projects" />;
  if (!isMobile || !tasksEnabled) return <ProjectsPage />;
  return <MobileTasksProjectsPager initialTab="projects" routePath="/projects" />;
}
