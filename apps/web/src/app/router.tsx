import { lazy, Suspense, useCallback, useState } from 'react';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { PortalContainerProvider } from '@nodus/ui/lib/portal-container';

import { useAuthStore } from '../shared/auth-store.js';
import { isDesktopShell } from '../shared/desktop/desktop-bridge.js';
import { useRemoveBootSplash } from './boot-splash.js';
import { PAGE_IMPORTS, preloadPage } from './page-imports.js';
import { pageLoader, type PreloadablePage } from './page-loader.js';
import { buildShellChildRoutes } from './router-routes.js';
import { AppShell } from './shell/app-shell.js';
import { RootNotFoundScreen, RootRouterErrorScreen } from './shell/system-screens.js';

/** Десктоп-рантайм вкладок загружается лениво только при `isDesktopShell()`, не раздувая браузерный бандл (#1992). */
const LazyDesktopWorkspaceShell = lazy(() =>
  import('./shell/tab-runtime/desktop-workspace-shell.js').then((m) => ({
    default: m.DesktopWorkspaceShell,
  })),
);

function DesktopWorkspaceShellRoute() {
  return (
    <Suspense fallback={null}>
      <LazyDesktopWorkspaceShell />
    </Suspense>
  );
}

/**
 * Реэкспорт `pageLoader` для прежних импортов (определение живёт в листовом
 * `./page-loader.ts`, чтобы исключить цикл `router ↔ shell`).
 */
export { pageLoader, type PreloadablePage };

const LoginPage = pageLoader(PAGE_IMPORTS.login);
const ForgotPasswordPage = pageLoader(PAGE_IMPORTS.forgotPassword);
const InviteAcceptPage = pageLoader(PAGE_IMPORTS.inviteAccept);
const PasswordResetPage = pageLoader(PAGE_IMPORTS.passwordReset);

/**
 * Корневая рамка SPA:
 * - снимает стартовую заставку `index.html`;
 * - в десктоп-оболочке монтирует единый `globalOverlayContainer` (`z-[90] isolate`,
 *   `data-global-overlay=""`) через `PortalContainerProvider`, чтобы глобальные окна
 *   (`Ctrl+K`, Центр уведомлений, «Что нового», `AppUpdateWindow`, меню `TabsStrip`
 *   и `DownloadsPopover`) всегда были поверх `ShellPanel` (`z-[85]`) — в том числе
 *   на `/login`, `/invite/*` и `/reset/*` (Р1, Р4, #1992).
 */
export function RootGate() {
  useRemoveBootSplash();
  const inShell = isDesktopShell();
  const [globalOverlayNode, setGlobalOverlayNode] = useState<HTMLElement | null>(null);
  const captureGlobalOverlay = useCallback((node: HTMLDivElement | null) => {
    if (node) setGlobalOverlayNode(node);
  }, []);

  if (!inShell) return <Outlet />;

  return (
    <PortalContainerProvider container={globalOverlayNode}>
      <Outlet />
      <div
        ref={captureGlobalOverlay}
        data-global-overlay=""
        className="pointer-events-none fixed inset-0 z-[90] isolate"
      />
    </PortalContainerProvider>
  );
}

const rootRoute = createRootRoute({
  component: RootGate,
  errorComponent: RootRouterErrorScreen,
  notFoundComponent: RootNotFoundScreen,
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

/** Самостоятельный сброс пароля (#1486): без `requireAnonymous`. */
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordPage,
});

/** Фоновый прогрев текущей сессии на публичных страницах токена (W9-16). */
const warmPublicAuth = () => {
  void useAuthStore.getState().bootstrap();
};

const inviteAcceptRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: InviteAcceptPage,
  beforeLoad: warmPublicAuth,
});

const passwordResetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset/$token',
  component: PasswordResetPage,
  beforeLoad: warmPublicAuth,
});

const desktopMode = isDesktopShell();

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  component: desktopMode ? DesktopWorkspaceShellRoute : AppShell,
  beforeLoad: requireAuth,
});

/** Создаёт полный браузерный роутер со всеми дочерними маршрутами разделов. */
function createBrowserRouter() {
  const fullTree = rootRoute.addChildren([
    loginRoute,
    forgotPasswordRoute,
    inviteAcceptRoute,
    passwordResetRoute,
    shellRoute.addChildren([...buildShellChildRoutes(shellRoute)]),
  ]);
  return createRouter({
    routeTree: fullTree,
    defaultPreload: 'intent',
  });
}

/**
 * Создаёт лёгкий корневой роутер десктопа (`isDesktopShell()`, Р2 #1992):
 * под pathless `shellRoute` монтируются только заглушки `'/'` и `'$'` без
 * `loader`/`beforeLoad`, чтобы любой авторизованный URL попадал в
 * `DesktopWorkspaceShell` без 404, а реальные маршруты жили внутри per-tab `createTabRouter`.
 */
function createDesktopRootRouter() {
  const desktopTree = rootRoute.addChildren([
    loginRoute,
    forgotPasswordRoute,
    inviteAcceptRoute,
    passwordResetRoute,
    shellRoute.addChildren([
      createRoute({
        getParentRoute: () => shellRoute,
        path: '/',
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: '$',
        component: () => null,
      }),
    ]),
  ]);
  return createRouter({
    routeTree: desktopTree,
    defaultPreload: 'intent',
  });
}

/** Полный статический тип роутера (единый для `useNavigate`, `<Link>` и `Register`). */
type FullAppRouter = ReturnType<typeof createBrowserRouter>;

export const router: FullAppRouter = desktopMode
  ? (createDesktopRootRouter() as unknown as FullAppRouter)
  : createBrowserRouter();

// Чанк открытого раздела — сразу, параллельно входу (refresh → me).
void preloadPage(window.location.pathname);

// Смена auth-статуса (logout, протухшая сессия) → повторный beforeLoad.
useAuthStore.subscribe((state, prev) => {
  if (state.status !== prev.status) {
    void router.invalidate();
  }
});

declare module '@tanstack/react-router' {
  interface Register {
    router: FullAppRouter;
  }
}
