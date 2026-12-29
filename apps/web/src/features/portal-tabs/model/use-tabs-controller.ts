import { useLayoutEffect, useRef } from 'react';
import { useRouter } from '@tanstack/react-router';

import { useAuthStore } from '../../../shared/auth-store.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { syncWindowHref } from '../../../shared/lib/active-tab-router.js';
import {
  activeTab,
  clearLegacyPortalTabsStorage,
  rehydrateForUser,
  usePortalTabsStore,
} from './tabs-store.js';

/** Минимальный срез роутера для проверки существования маршрута. */
export type RouteMatcher = {
  getMatchedRoutes?: (
    pathname: string,
  ) => [ReadonlyArray<{ id: string }>, Record<string, string>, unknown];
};

/**
 * Проверяет, ведёт ли адрес вкладки на существующий маршрут внутри оболочки
 * `AppShell` (`shell`). Удалённые/перемещённые разделы (например `/employees`,
 * `/kb` после #1239) и страницы вне оболочки (`/login`, `/invite/*`, `/reset/*`)
 * отклоняются, чтобы персист вкладок не загонял десктоп в вечный 404 (#1290).
 */
export function isValidShellTabUrl(router: RouteMatcher, href: string): boolean {
  if (!href.startsWith('/')) return false;
  const pathname = href.split('?')[0]?.split('#')[0] ?? '';
  if (!pathname) return false;
  // Минимальные моки роутера в unit-тестах без getMatchedRoutes считаются валидными.
  if (typeof router.getMatchedRoutes !== 'function') return true;
  const [branch, rawParams, foundRoute] = router.getMatchedRoutes(pathname);
  // getMatchedRoutes работает в fuzzy-режиме: несовпавший хвост под живым
  // префиксом (например `/company/deleted`) попадает в `rawParams['**']`,
  // и сам роутер отдаёт по нему 404 (#1290).
  if (!foundRoute || rawParams['**']) return false;
  return branch.some((route) => route.id === '/shell' || route.id === 'shell');
}

/**
 * Контроллер старта, санации и сессий вкладок десктоп-оболочки (#1038, #1992):
 * перечитывает per-user вкладки из `localStorage`, чистит устаревшие URL через
 * `routeMatcher` (`getShellValidationRouter()` в десктопе), засеивает стартовую
 * вкладку и при смене пользователя / выходе полностью очищает ресурсы вкладок.
 * Навигация и история `◀ ▶` живут в per-tab `createTabRouter` (`tab-runtime/`).
 */
export function useTabsController(routeMatcher?: RouteMatcher): void {
  const rootRouter = useRouter({ warn: false });
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useLayoutEffect(() => {
    if (!isDesktopShell()) {
      prevUserIdRef.current = userId;
      return;
    }
    const matcher: RouteMatcher = routeMatcher ?? (rootRouter as unknown as RouteMatcher) ?? {};
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;
    if (prevUserId !== undefined && prevUserId !== null && !userId) {
      // Выход из аккаунта: сбрасываем вкладки и их ресурсы без сидинга прежнего URL.
      rehydrateForUser(null);
      return;
    }
    const isDirectUserSwitch =
      prevUserId !== undefined && prevUserId !== null && userId !== null && prevUserId !== userId;
    if (userId) {
      rehydrateForUser(userId);
    } else {
      clearLegacyPortalTabsStorage();
    }

    const isValid = (url: string) => isValidShellTabUrl(matcher, url);
    const loc = rootRouter?.state.location;
    const current = loc
      ? `${loc.pathname}${loc.searchStr}`
      : typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}`
        : '/home';
    const fallback = isDirectUserSwitch ? '/home' : isValid(current) ? current : '/home';

    usePortalTabsStore.getState().sanitizeTabs(isValid, fallback);
    const state = usePortalTabsStore.getState();
    const tab = activeTab(state);
    if (!tab) {
      state.seedFromLocation(fallback);
      syncWindowHref(fallback);
      return;
    }
    syncWindowHref(tab.url);
  }, [routeMatcher, rootRouter, userId]);
}
