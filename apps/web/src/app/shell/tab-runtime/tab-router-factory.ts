import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  type AnyRouter,
  type RouteComponent,
} from '@tanstack/react-router';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { HISTORY_LIMIT } from '../../../features/portal-tabs/model/tabs-store-utils.js';
import { syncWindowHref } from '../../../shared/lib/active-tab-router.js';
import { buildShellChildRoutes } from '../../router-routes.js';
import { TabErrorScreen, TabNotFoundScreen } from './tab-screens.js';

/** Запись живого роутера одной вкладки с функцией снятия подписок. */
export interface TabRouterInstance {
  router: AnyRouter;
  dispose: () => void;
}

/** Собирает href вкладки (pathname + search без hash). */
function locationHref(loc: { pathname: string; search?: unknown; searchStr?: string }): string {
  const search = loc.searchStr ?? (typeof loc.search === 'string' ? loc.search : '');
  return `${loc.pathname}${search}`;
}

/**
 * Создаёт изолированный `MemoryRouter` для одной живой вкладки десктопа (#1992):
 * - строит свежий экземпляр `routeTree` через `buildShellChildRoutes` (т.к. `createRouter`
 *   мутирует узлы дерева маршрутов);
 * - инициализирует `createMemoryHistory` из сохранённой истории `(entries, initialIndex)`;
 * - зеркалирует `(entries, index, url)` в `usePortalTabsStore` через `history.subscribe`
 *   для индикаторов `◀ ▶`, заголовков и восстановления после Sleeping Tabs;
 * - синхронизирует `window.location` (через `replaceState`) строго для активной вкладки.
 */
export function createTabRouter(
  tabId: string,
  initialEntries: readonly string[],
  initialIndex: number,
  frameComponent: RouteComponent,
  onActiveLocationChange: () => void,
): TabRouterInstance {
  const safeEntries = initialEntries.length > 0 ? [...initialEntries] : ['/home'];
  const safeIndex = Math.min(Math.max(0, initialIndex), safeEntries.length - 1);

  const tabRootRoute = createRootRoute({
    component: frameComponent,
    errorComponent: TabErrorScreen,
    notFoundComponent: TabNotFoundScreen,
    validateSearch: (search: Record<string, unknown>) => search,
  });

  const routeTree = tabRootRoute.addChildren(buildShellChildRoutes(tabRootRoute));
  const memoryHistory = createMemoryHistory({
    initialEntries: safeEntries,
    initialIndex: safeIndex,
  });

  const router = createRouter({
    routeTree,
    history: memoryHistory,
    defaultPreload: 'intent',
  });

  // Локальное зеркало стека истории (у createMemoryHistory нет публичных `.entries`/`.index`).
  let entries = [...safeEntries];
  let index = safeIndex;

  const commitMirror = (href: string) => {
    if (entries.length > HISTORY_LIMIT) {
      const dropped = entries.length - HISTORY_LIMIT;
      entries = entries.slice(dropped);
      index = Math.max(0, index - dropped);
    }
    const store = usePortalTabsStore.getState();
    store.syncHistoryFromRouter(tabId, entries, index, href);
    if (store.activeId === tabId) {
      syncWindowHref(href);
      onActiveLocationChange();
    }
  };

  const unsubHistory = memoryHistory.subscribe(({ location, action }) => {
    const href = locationHref(location);
    const tsrIndex = (location.state as { __TSR_index?: unknown } | undefined)?.__TSR_index;

    switch (action.type) {
      case 'PUSH':
        entries = [...entries.slice(0, index + 1), href];
        index = entries.length - 1;
        break;
      case 'REPLACE':
        entries = [...entries];
        entries[index] = href;
        break;
      case 'BACK':
        index = Math.max(0, index - 1);
        entries[index] = href;
        break;
      case 'FORWARD':
        index = Math.min(entries.length - 1, index + 1);
        entries[index] = href;
        break;
      case 'GO':
        if (typeof tsrIndex === 'number' && tsrIndex >= 0 && tsrIndex < entries.length) {
          index = tsrIndex;
          entries[index] = href;
        } else {
          const matched = entries.lastIndexOf(href);
          if (matched >= 0) index = matched;
          else entries[index] = href;
        }
        break;
    }

    commitMirror(href);
  });

  const unsubResolved = router.subscribe('onResolved', ({ toLocation }) => {
    const href = locationHref(toLocation);
    if (entries[index] !== href) {
      entries = [...entries];
      entries[index] = href;
    }
    commitMirror(href);
  });

  return {
    router: router as unknown as AnyRouter,
    dispose: () => {
      unsubHistory();
      unsubResolved();
      (router as unknown as { clearCache?: () => void }).clearCache?.();
    },
  };
}
