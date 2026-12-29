import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type AnyRoute,
} from '@tanstack/react-router';

import { prefetchReportsWorkspace } from '../features/reports/api/reports-prefetch.js';
import { prefetchTasksBoard } from '../features/tasks/api/tasks-board-prefetch.js';
import { calendarAvailableForModules } from '../shared/api/calendar-available.js';
import { isModuleEnabledFor } from '../shared/api/module-available.js';
import { useAuthStore } from '../shared/auth-store.js';
import { queryClient } from '../shared/lib/query-client.js';
import { useUiPrefsStore } from '../shared/preferences/ui-prefs-store.js';
import { automationBeforeLoad } from './legacy-automation-search.js';
import { withModuleGuard } from './module-guard.js';
import { PAGE_IMPORTS } from './page-imports.js';
import { pageLoader } from './page-loader.js';
import { browserAllowsWarmup, warmCalendarData } from './shell/module-warmup.js';
import { RAIL_MODULES } from './shell/nav-registry.js';
import { resolveHidden, resolveOrder } from './shell/ui-prefs.js';

/** Ленивые страницы разделов портала (единые загрузчики для браузера и вкладок десктопа). */
const HomePage = pageLoader(PAGE_IMPORTS.home);
const MenuPage = pageLoader(PAGE_IMPORTS.menu);
const TasksPage = withModuleGuard(pageLoader(PAGE_IMPORTS.tasks), (m) =>
  isModuleEnabledFor('tasks', 'tasks', m),
);
const LettersPage = withModuleGuard(pageLoader(PAGE_IMPORTS.letters), (m) =>
  isModuleEnabledFor('correspondence', 'letters', m),
);
const CounterpartiesPage = withModuleGuard(pageLoader(PAGE_IMPORTS.crm), (m) =>
  isModuleEnabledFor('crm', 'crm', m),
);
const ProjectsPage = withModuleGuard(pageLoader(PAGE_IMPORTS.projects), (m) =>
  isModuleEnabledFor('projects', 'projects', m),
);
const CalendarPage = withModuleGuard(
  pageLoader(PAGE_IMPORTS.calendar),
  calendarAvailableForModules,
);
const ChatPage = withModuleGuard(pageLoader(PAGE_IMPORTS.chat), (m) =>
  isModuleEnabledFor('chat', 'chat', m),
);
const FileViewerPage = pageLoader(PAGE_IMPORTS.file);
const CompanyPage = pageLoader(PAGE_IMPORTS.company);
const ReportsPage = pageLoader(PAGE_IMPORTS.reports);
const AutomationPage = pageLoader(PAGE_IMPORTS.automation);
const PortalSettingsPage = pageLoader(PAGE_IMPORTS.settings);

/**
 * Условие включения dev-галереи `/dev/ui` (#257) — ОДНО инлайн-выражение:
 * только так Vite/rollup сворачивают его до литерала `false` в проде и
 * вырезают маршрут с чанком из prod-бандла.
 */
const devUiEnabled = import.meta.env.DEV || import.meta.env.VITE_SANDBOX_DEV_UI === '1';

const DevUiPage = devUiEnabled
  ? pageLoader(() => import('./dev-ui/dev-ui-page.js').then((m) => ({ default: m.DevUiPage })))
  : null;

/**
 * Фабрика дочерних маршрутов оболочки (#1992): `@tanstack/react-router` 1.x
 * мутирует узлы `routeTree` внутри `createRouter`, поэтому каждая вкладка
 * десктопа (`createTabRouter`) и браузерный `shellRoute` обязаны получать
 * собственный свежий набор узлов маршрута.
 */
export function buildShellChildRoutes<TParent extends AnyRoute>(parentRoute: TParent) {
  const getParentRoute = () => parentRoute;

  const homeRoute = createRoute({
    getParentRoute,
    path: '/home',
    component: HomePage,
  });

  const mobileMenuRoute = createRoute({
    getParentRoute,
    path: '/menu',
    component: MenuPage,
  });

  // Стартовая переадресация (#4): корень ведёт на первый ВИДИМЫЙ модуль
  // персонального порядка с сохранением query-параметров (`?cards=`, `?occ=`).
  const indexRoute = createRoute({
    getParentRoute,
    path: '/',
    beforeLoad: ({ search }) => {
      const { personal } = useUiPrefsStore.getState();
      const activeModules = useAuthStore.getState().user?.modules;
      const enabledRail = RAIL_MODULES.filter((m) => !m.enabled || m.enabled(activeModules));
      const ids = enabledRail.map((m) => m.id);
      const order = resolveOrder(ids, personal.navOrder);
      const hidden = resolveHidden(ids, personal.navHidden);
      const firstId = order.find((id) => !hidden.includes(id));
      const first = enabledRail.find((m) => m.id === firstId);
      throw redirect({
        to: first?.to ?? '/home',
        search: search as Record<string, unknown>,
        replace: true,
      });
    },
    component: () => null,
  });

  const tasksRoute = createRoute({
    getParentRoute,
    path: '/tasks',
    loader: () => {
      const activeModules = useAuthStore.getState().user?.modules;
      if (browserAllowsWarmup() && isModuleEnabledFor('tasks', 'tasks', activeModules)) {
        void prefetchTasksBoard(queryClient).catch(() => undefined);
      }
    },
    component: TasksPage,
  });

  const lettersRoute = createRoute({
    getParentRoute,
    path: '/letters',
    component: LettersPage,
  });

  const crmRoute = createRoute({
    getParentRoute,
    path: '/crm',
    component: CounterpartiesPage,
  });

  const projectsRoute = createRoute({
    getParentRoute,
    path: '/projects',
    component: ProjectsPage,
  });

  const calendarRoute = createRoute({
    getParentRoute,
    path: '/calendar',
    loader: ({ location }) => {
      void warmCalendarData(location.search).catch(() => undefined);
    },
    component: CalendarPage,
  });

  const chatRoute = createRoute({
    getParentRoute,
    path: '/chat',
    component: ChatPage,
  });

  const chatConversationRoute = createRoute({
    getParentRoute,
    path: '/chat/$conversationId',
    component: ChatPage,
  });

  const fileViewerRoute = createRoute({
    getParentRoute,
    path: '/files/$fileId',
    component: FileViewerPage,
  });

  // Единый родительский маршрут `/company` (#1239): сотрудники, структура,
  // отсутствия, база знаний (`/company/kb*`) и права доступа.
  const companyRoute = createRoute({
    getParentRoute,
    path: '/company',
    component: CompanyPage,
  });
  const companyIndexRoute = createRoute({
    getParentRoute: () => companyRoute,
    path: '/',
  });
  const companyKbRoute = createRoute({
    getParentRoute: () => companyRoute,
    path: '/kb',
  });
  const companyKbSpaceRoute = createRoute({
    getParentRoute: () => companyRoute,
    path: '/kb/spaces/$spaceId',
  });
  const companyKbPageRoute = createRoute({
    getParentRoute: () => companyRoute,
    path: '/kb/pages/$pageId',
  });

  // Единый родительский маршрут `/reports` (#1466).
  const reportsRoute = createRoute({
    getParentRoute,
    path: '/reports',
    loader: () => {
      const activeModules = useAuthStore.getState().user?.modules;
      if (browserAllowsWarmup() && isModuleEnabledFor('reports', 'reports', activeModules)) {
        void prefetchReportsWorkspace(queryClient).catch(() => undefined);
      }
    },
    component: ReportsPage,
  });
  const reportsIndexRoute = createRoute({
    getParentRoute: () => reportsRoute,
    path: '/',
    beforeLoad: ({ search }) => {
      throw redirect({
        to: '/reports/my',
        search: search as Record<string, unknown>,
        replace: true,
      });
    },
  });
  /** Создаёт вложенный маршрут раздела «Отчёты» с сохранением литерального типа пути. */
  const reportChild = <const TPath extends string>(path: TPath) =>
    createRoute({ getParentRoute: () => reportsRoute, path });

  const automationRoute = createRoute({
    getParentRoute,
    path: '/automation',
    beforeLoad: automationBeforeLoad,
    component: AutomationPage,
  });

  const settingsRoute = createRoute({
    getParentRoute,
    path: '/settings',
    component: PortalSettingsPage,
  });

  const devUiRoute =
    devUiEnabled && DevUiPage
      ? createRoute({
          getParentRoute,
          path: '/dev/ui',
          component: DevUiPage,
        })
      : null;

  return [
    indexRoute,
    homeRoute,
    mobileMenuRoute,
    tasksRoute,
    lettersRoute,
    crmRoute,
    projectsRoute,
    calendarRoute,
    chatRoute,
    chatConversationRoute,
    fileViewerRoute,
    companyRoute.addChildren([
      companyIndexRoute,
      companyKbRoute,
      companyKbSpaceRoute,
      companyKbPageRoute,
    ]),
    reportsRoute.addChildren([
      reportsIndexRoute,
      reportChild('/shared'),
      reportChild('/shared/$reportId'),
      reportChild('/my'),
      reportChild('/my/$reportId'),
      reportChild('/templates'),
      reportChild('/templates/$reportId'),
      reportChild('/access'),
    ]),
    automationRoute,
    settingsRoute,
    ...(devUiRoute ? [devUiRoute] : []),
  ] as const;
}

/** Минимальный срез роутера для проверки существования маршрута вкладки. */
export type ShellRouteMatcher = {
  getMatchedRoutes?: (
    pathname: string,
  ) => [ReadonlyArray<{ id: string }>, Record<string, string>, unknown];
};

let validationRouter: ShellRouteMatcher | null = null;

/**
 * Ленивый singleton-матчер реальных маршрутов оболочки (#1992): используется в
 * десктопе, где корневой `router` держит под `shellRoute` только заглушки `'/'`/`'$'`,
 * а реальные маршруты живут внутри per-tab `createTabRouter`.
 */
export function getShellValidationRouter(): ShellRouteMatcher {
  if (validationRouter) return validationRouter;
  const root = createRootRoute({
    validateSearch: (search: Record<string, unknown>) => search,
  });
  const shell = createRoute({
    getParentRoute: () => root,
    id: 'shell',
  });
  const tree = root.addChildren([shell.addChildren(buildShellChildRoutes(shell))]);
  validationRouter = createRouter({
    routeTree: tree,
    history: createMemoryHistory({ initialEntries: ['/home'] }),
  }) as unknown as ShellRouteMatcher;
  return validationRouter;
}
