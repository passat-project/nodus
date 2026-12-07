import { createElement, type ComponentType, type FunctionComponent } from 'react';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router';

import { markChunkLoaded, reloadOnceOnChunkError } from './chunk-reload.js';
import { AppShell } from './shell/app-shell.js';
import { PAGE_IMPORTS, preloadPage } from './page-imports.js';
import { RAIL_MODULES } from './shell/nav-registry.js';
import { RootNotFoundScreen, RootRouterErrorScreen } from './shell/system-screens.js';
import { resolveHidden, resolveOrder } from './shell/ui-prefs.js';
import { useUiPrefsStore } from '../shared/preferences/ui-prefs-store.js';
import { useAuthStore } from '../shared/auth-store.js';
import { useRemoveBootSplash } from './boot-splash.js';
import { prefetchPersonalBoard } from '../features/tasks/api/tasks-board-prefetch.js';
import { queryClient } from '../shared/lib/query-client.js';
import { browserAllowsWarmup } from './shell/module-warmup.js';

/**
 * Страница раздела отвечает на `preload()` (#1051): роутер зовёт его при
 * наведении и фокусе на ссылку раздела (`defaultPreload: 'intent'`) — чанк
 * грузится до клика. Предзагрузка guard НЕ включает: после выкатки устаревший
 * чанк перезагружал бы страницу по одному наведению, с потерей несохранённого
 * ввода.
 *
 * Страница — НЕ `React.lazy`: тот при первом рендере всегда приостанавливается,
 * даже когда код давно загружен, а React после приостановки держит контент ещё
 * 300 мс (`FALLBACK_THROTTLE_MS`; react.dev, `<Suspense>`: «reveals suspended
 * content at most once every 300ms»). Прогретый раздел простаивал треть
 * секунды прежде, чем начать грузить данные (#1051, замер: раздел монтировался
 * через 360 мс после клика). Здесь код, полученный предзагрузкой, рендерится
 * сразу; ждёт импорта только раздел, которого на руках нет.
 *
 * Guard гибели чанка после деплоя (репорт владельца 24.09, #88) включён только
 * реальным входом; семантика — общая в `chunk-reload.ts`.
 */
type PageModule = { default: ComponentType };
export type PreloadablePage = FunctionComponent & { preload: () => Promise<void> };

export function pageLoader(loader: () => Promise<PageModule>): PreloadablePage {
  let pending: Promise<PageModule> | undefined;
  /** Код раздела на руках — признак ставится раньше, чем разрешится промис. */
  let loaded: ComponentType | undefined;
  let reloading = false;
  /** Один импорт на все пути; отказ не копится — следующая попытка пробует снова. */
  const importPage = (): Promise<PageModule> => {
    pending ??= loader().then(
      (module) => {
        loaded = module.default;
        markChunkLoaded();
        return module;
      },
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  /** Реальный вход кода на руках не принёс: отказ включает guard. */
  const enter = async (): Promise<PageModule> => {
    try {
      return await importPage();
    } catch (error) {
      // Запущенный reload не отменить: повторный рендер не должен «снимать»
      // флаг и показывать ошибку поверх уходящей страницы.
      if (reloading || reloadOnceOnChunkError()) {
        reloading = true;
        return new Promise<never>(() => {});
      }
      throw error;
    }
  };
  const Page: PreloadablePage = function Page() {
    if (!loaded) throw enter();
    return createElement(loaded);
  };
  // Провал предзагрузки не рвёт страницу и не перезагружает её: вход повторит
  // импорт сам — и уже его guard решает, перезагружать ли.
  Page.preload = () =>
    importPage().then(
      () => undefined,
      () => undefined,
    );
  return Page;
}

const LoginPage = pageLoader(PAGE_IMPORTS.login);
const InviteAcceptPage = pageLoader(PAGE_IMPORTS.inviteAccept);
const PasswordResetPage = pageLoader(PAGE_IMPORTS.passwordReset);
const HomePage = pageLoader(PAGE_IMPORTS.home);
const TasksPage = pageLoader(PAGE_IMPORTS.tasks);
const LettersPage = pageLoader(PAGE_IMPORTS.letters);
const CounterpartiesPage = pageLoader(PAGE_IMPORTS.crm);
const ProjectsPage = pageLoader(PAGE_IMPORTS.projects);
const ChatPage = pageLoader(PAGE_IMPORTS.chat);
const CompanyPage = pageLoader(PAGE_IMPORTS.company);
const AutomationPage = pageLoader(PAGE_IMPORTS.automation);
const PortalSettingsPage = pageLoader(PAGE_IMPORTS.settings);

/**
 * Роутер SPA (TanStack Router, code-splitting по разделам).
 * Карточки сущностей — НЕ маршруты: единый стек поверх любого раздела
 * (ADR-0009, search `?cards=task:id,project:id`, хост CardStackHost в
 * AppShell): все карточки одной геометрии, наслаиваются без ограничения
 * глубины и комбинаторики вложенных роутов, закрытие верхней возвращает
 * к прежней. Разделные search-параметры (папка писем, тред канала) живут
 * рядом и при открытии карточки сохраняются.
 */
/**
 * Корневая рамка: первый экран приложения (оболочка, страница входа) снимает
 * стартовую заставку `index.html` — до него она держится на экране всё время
 * загрузки скриптов и входа. Системные экраны снимают её сами: они заменяют
 * эту рамку, а не рендерятся в ней.
 */
export function RootGate() {
  useRemoveBootSplash();
  return <Outlet />;
}

const rootRoute = createRootRoute({
  component: RootGate,
  // Системные экраны — русские, с выходом на главную (аудит #45) и панелью окна в оболочке (#1290).
  errorComponent: RootRouterErrorScreen,
  notFoundComponent: RootNotFoundScreen,
  // Search свободной формы (разделные параметры + стек карточек): identity
  // validateSearch даёт тип Record<string, unknown> для search-апдейтеров
  // navigate и наследование параметров дочерними маршрутами.
  validateSearch: (search: Record<string, unknown>) => search,
});

async function requireAnonymous(): Promise<void> {
  await useAuthStore.getState().bootstrap();
  if (useAuthStore.getState().status === 'authenticated') {
    throw redirect({ to: '/' });
  }
}

async function requireAuth(): Promise<void> {
  await useAuthStore.getState().bootstrap();
  const { status } = useAuthStore.getState();
  // 'unknown' после bootstrap — сервер недоступен (обрыв сети, 5xx), а не
  // мёртвая сессия: на /login не уводим (живая cookie, вход «сломан» лишь
  // временно) — экран ошибки роутера с «Обновить страницу»; следующий
  // заход повторит bootstrap (статус не залип в anonymous).
  if (status === 'unknown') {
    throw new Error('auth bootstrap: сервер недоступен');
  }
  if (status !== 'authenticated') {
    throw redirect({ to: '/login' });
  }
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
  beforeLoad: requireAnonymous,
});

/** Публичные страницы одноразовых ссылок (#101): доступны и анониму, и
 *  вошедшему — смена учётки подтверждается на самой странице. */
const inviteAcceptRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: InviteAcceptPage,
});

const passwordResetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset/$token',
  component: PasswordResetPage,
});

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  component: AppShell,
  beforeLoad: requireAuth,
});

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/home',
  component: HomePage,
});

/**
 * Стартовая переадресация (концепт «Персональный порядок», #4): корень не
 * рендерит раздел, а ЗАМЕЩАЮЩЕ (replace — «/» не оседает в истории) ведёт
 * на ПЕРВЫЙ модуль личного порядка рейки. У каждого раздела — канонический
 * адрес (Главная — '/home'): иначе сдвинутая с первого места Главная стала
 * бы недостижимой (best practice, подтверждено research — gotchas).
 * Персональный порядок читается синхронно из per-user `localStorage`-кэша
 * (`ui-prefs-store.ts`, фоновая гидратация с сервера идёт в `ui-prefs-sync.ts`),
 * поэтому переадресация выполняется без сетевой задержки и вспышки.
 */
const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  beforeLoad: () => {
    const { personal } = useUiPrefsStore.getState();
    const activeModules = useAuthStore.getState().user?.modules;
    const enabledRail = RAIL_MODULES.filter((m) => !m.enabled || m.enabled(activeModules));
    const ids = enabledRail.map((m) => m.id);
    const order = resolveOrder(ids, personal.navOrder);
    const hidden = resolveHidden(ids, personal.navHidden);
    // Стартовый экран — первый ВИДИМЫЙ модуль (скрытый «с верху» не считается).
    const firstId = order.find((id) => !hidden.includes(id));
    const first = enabledRail.find((m) => m.id === firstId);
    throw redirect({ to: first?.to ?? '/home', replace: true });
  },
  component: () => null,
});

const tasksRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/tasks',
  // Данные доски — в кэш заранее (#1051): роутер зовёт loader и при наведении
  // на раздел (defaultPreload: 'intent'), и при входе. Переход не блокирует:
  // страница монтируется сразу, её запросы примыкают к начатым.
  loader: () => {
    if (browserAllowsWarmup()) void prefetchPersonalBoard(queryClient).catch(() => undefined);
  },
  component: TasksPage,
});

const lettersRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/letters',
  component: LettersPage,
});

const crmRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/crm',
  component: CounterpartiesPage,
});

const projectsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/projects',
  component: ProjectsPage,
});

const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/chat',
  component: ChatPage,
});
const chatConversationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/chat/$conversationId',
  component: ChatPage,
});

// Единый родительский маршрут `/company` (#1239): объединяет сотрудников,
// структуру, отсутствия, базу знаний (`/company/kb*`) и общие права доступа.
// Переходы внутри `/company/kb*` не размонтируют `CompanyRoute`/`KbPage` (#1219).
const companyRoute = createRoute({
  getParentRoute: () => shellRoute,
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

const automationRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/automation',
  component: AutomationPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: PortalSettingsPage,
});

/**
 * Dev-галерея дизайн-системы (#257) — единственный экран `/dev/ui`.
 *
 * Флаг сборки — в ОДНОМ месте: `devUiEnabled`. Экран нужен владельцу живым на
 * песочнице (preview-сборка `:4173`), поэтому кроме dev-режима Vite он
 * включается флагом `VITE_SANDBOX_DEV_UI=1`, который выставляет ТОЛЬКО
 * `scripts/live-stack.mjs`. Прод (CI/docker) флага не получает: `vite.config`
 * превращает его в статичный `'0'`, выражение сворачивается в `false`, и
 * rollup выкидывает и фабрику маршрута, и её lazy-импорт (проверка — grep по
 * `apps/web/dist`: `/dev/ui`, `DevUiPage`, `dev-ui`; строки экрана — отдельный
 * экспорт i18n, отсекается тем же деревом). При выключенном флаге
 * `devUiRoute` = null → спред в дереве ниже ничего не добавляет.
 */
function createDevUiRoute() {
  const DevUiPage = pageLoader(() =>
    import('./dev-ui/dev-ui-page.js').then((m) => ({ default: m.DevUiPage })),
  );
  return createRoute({
    getParentRoute: () => shellRoute,
    path: '/dev/ui',
    component: DevUiPage,
  });
}

/**
 * Условие включения экрана — ОДНО инлайн-выражение (без вызова функции):
 * только так Vite/rollup сворачивают его до литерала и вырезают маршрут с
 * чанком из прод-бандла. Значения приходят статично: `DEV` и
 * `VITE_SANDBOX_DEV_UI` (последний задаёт `vite.config.ts` из process.env —
 * `'1'` только у сборки песочницы). Проверка обеих веток — route-тесты в
 * `router-dev.test.ts` (подмена env) и grep по `apps/web/dist` в гейтах.
 */
const devUiEnabled = import.meta.env.DEV || import.meta.env.VITE_SANDBOX_DEV_UI === '1';
const devUiRoute = devUiEnabled ? createDevUiRoute() : null;

const routeTree = rootRoute.addChildren([
  loginRoute,
  inviteAcceptRoute,
  passwordResetRoute,
  shellRoute.addChildren([
    indexRoute,
    homeRoute,
    tasksRoute,
    lettersRoute,
    crmRoute,
    projectsRoute,
    chatRoute,
    chatConversationRoute,
    companyRoute.addChildren([
      companyIndexRoute,
      companyKbRoute,
      companyKbSpaceRoute,
      companyKbPageRoute,
    ]),
    automationRoute,
    settingsRoute,
    // Dev-галерея (#257): в прод-сборке `devUiRoute` = null → пустой спред.
    ...(devUiRoute ? [devUiRoute] : []),
  ]),
]);

export const router = createRouter({
  routeTree,
  // Наведение на раздел — за 50 мс до клика чанк страницы уже грузится:
  // переход не ждёт сети (#1051).
  defaultPreload: 'intent',
});

// Чанк открытого раздела — сразу, параллельно входу (refresh → me), а не после
// него: после обновления страницы раздел открывается на шаг водопада раньше.
void preloadPage(window.location.pathname);

// Смена auth-статуса (logout, протухшая сессия) → повторный beforeLoad:
// защищённый маршрут сам уйдёт на /login, /login — на главную.
useAuthStore.subscribe((state, prev) => {
  if (state.status !== prev.status) {
    void router.invalidate();
  }
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
