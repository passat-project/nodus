import { useEffect, useLayoutEffect, useRef } from 'react';
import { useRouter } from '@tanstack/react-router';

import { useAuthStore } from '../../../shared/auth-store.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { registerTabBridge } from '../../../shared/lib/tab-bridge.js';
import {
  activeTab,
  clearLegacyPortalTabsStorage,
  rehydrateForUser,
  usePortalTabsStore,
} from './tabs-store.js';

/**
 * Контроллер вкладок (#1038 фаза C) — ЕДИНСТВЕННАЯ точка связки стора
 * вкладок с роутером TanStack. Монтируется из AppShell ТОЛЬКО в оболочке
 * (внутри эффектов гард isDesktopShell(): в браузере подписок нет и стор
 * остаётся неактивным). Три эффекта:
 *
 *  (в) старт сессии — персист вернул вкладки: ведём роутер на адрес активной
 *      (replace — стартовый адрес мусорный, дубль в истории не нужен); вкладок
 *      нет (первый запуск или валидация отбросила хранилище) — seeding
 *      текущим адресом;
 *  (б) намерение навигации — navSeq растёт (switchTab/openTab/back/forward):
 *      ведём роутер на ТЕКУЩУЮ запись истории активной вкладки (push);
 *  (а) запись внешней навигации — подписка router.subscribe('onResolved'):
 *      адрес, на который пришли, отличается от текущей записи активной
 *      вкладки ⇔ это внешняя навигация (ссылка, поиск, deep-link) — пишем её
 *      в историю вкладки. Переключение/назад-вперёд/restore приходят ровно
 *      на запись вкладки — внутренний флаг не нужен: совпадение адресов и
 *      есть признак «своей» навигации, дубликаты и гонки флагов исключены.
 *
 * Роутер берётся хуком useRouter (контекст под AppShell есть), события
 * читают стор через getState — переподписок на смену состава вкладок нет.
 */

/** href вкладки: pathname+search без hash (hash — не навигация вкладки). */
function tabHref(location: { pathname: string; searchStr: string }): string {
  return location.pathname + location.searchStr;
}

/** Минимальный срез роутера для проверки существования маршрута. */
type RouteMatcher = {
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

export function useTabsController(): void {
  const router = useRouter();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  // Мост для shared-слоя и чужих фич (chat, top-bar, мост оболочки):
  // открытие вкладок и сессионный заголовок активной — до регистрации no-op.
  useEffect(
    () =>
      registerTabBridge({
        openInNewTab: (url, options) =>
          usePortalTabsStore.getState().openTab(url, { focus: options?.focus ?? true }),
        openOrFocusTab: (url, prefix) => {
          const state = usePortalTabsStore.getState();
          const tab = state.tabs.find((t) => t.url.startsWith(prefix));
          if (tab) {
            state.activate(tab.id); // роутер ведёт вызвавший
            return;
          }
          const id = state.openTab(url, { focus: false });
          state.activate(id); // активна сразу, но navigate — за вызвавшим
        },
        setActiveTabTitle: (title) => usePortalTabsStore.getState().setTabTitle(title),
        onNavigationGuardDecision: (decision) => {
          const state = usePortalTabsStore.getState();
          if (decision === 'blocked') state.rollbackPendingNavigation();
          else if (decision === 'proceed') state.applyPendingNavigation();
          else state.discardPendingNavigation();
        },
      }),
    [],
  );

  // (в) старт сессии — useLayoutEffect: полоса вкладок уже отрисована в кадре
  // (ShellPanel — потомок), санация + seeding/restore ДО краски — без вспышки
  // пустой полосы и без редиректа на удалённые маршруты (#1290).
  useLayoutEffect(() => {
    if (!isDesktopShell()) {
      prevUserIdRef.current = userId;
      return;
    }
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;
    if (prevUserId !== undefined && prevUserId !== null && !userId) {
      // Выход из аккаунта: сбрасываем вкладки в памяти без сидинга предыдущего URL.
      rehydrateForUser(null);
      return;
    }
    const isDirectUserSwitch =
      prevUserId !== undefined && prevUserId !== null && userId !== null && prevUserId !== userId;
    if (userId) {
      // Перечитываем вкладки текущего пользователя ДО санации и сидинга (W14-19),
      // чтобы не унаследовать вкладки или URL прежнего сотрудника.
      rehydrateForUser(userId);
    } else {
      clearLegacyPortalTabsStorage();
    }
    const isValid = (url: string) => isValidShellTabUrl(router, url);
    const current = tabHref(router.state.location);
    const fallback = isDirectUserSwitch ? '/home' : isValid(current) ? current : '/home';
    usePortalTabsStore.getState().sanitizeTabs(isValid, fallback);
    const state = usePortalTabsStore.getState();
    const tab = activeTab(state);
    if (!tab) {
      state.seedFromLocation(fallback);
      if (isDirectUserSwitch && current !== fallback) {
        void router.navigate({ href: fallback, replace: true });
      }
      return;
    }
    if (tab.url !== current) void router.navigate({ href: tab.url, replace: true });
  }, [router, userId]);

  useEffect(() => {
    if (!isDesktopShell()) return;
    const isValid = (url: string) => isValidShellTabUrl(router, url);
    return usePortalTabsStore.subscribe((state, prev) => {
      if (state.navSeq === prev.navSeq) return;
      const tab = activeTab(state);
      if (!tab) return;
      if (!isValid(tab.url)) {
        state.sanitizeTabs(isValid, '/home');
        const recovered = activeTab(usePortalTabsStore.getState());
        if (recovered) void router.navigate({ href: recovered.url, replace: true });
        return;
      }
      void router.navigate({ href: tab.url, replace: false });
    });
  }, [router]);

  useEffect(() => {
    if (!isDesktopShell()) return;
    return router.subscribe('onResolved', ({ toLocation }) => {
      const href = tabHref(toLocation);
      if (!isValidShellTabUrl(router, href)) return;
      const state = usePortalTabsStore.getState();
      state.settlePendingNavigation();
      const tab = activeTab(state);
      if (!tab || href === tab.url) return; // «своя» навигация — уже учтена
      state.recordNavigation(href);
    });
  }, [router]);
}
