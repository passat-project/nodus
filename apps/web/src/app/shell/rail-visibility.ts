import { useRouterState } from '@tanstack/react-router';

import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import {
  hasActiveTabRouterAdapter,
  useActiveTabLocation,
} from '../../shared/lib/active-tab-router.js';
import { BROWSER_TAB_ID, useTabId } from '../../shared/lib/tab-context.js';

/**
 * Служебная полоса СКРЫТА на мессенджере (`/chat*`) и на полноэкранной вкладке
 * документа (`/files/*`, #2012): мягкая рама и карточки расширяются до правого края.
 *
 * Внутри `TabShellPane` (`tabId !== BROWSER_TAB_ID`) читает pathname СВОЕЙ вкладки
 * (карточка в фоновой вкладке не меняет геометрию при уходе на `/chat` в другой вкладке);
 * в глобальной `RightRail` / `DesktopWorkspaceShell` читает pathname активной вкладки (#1992).
 */
export function useRailHidden(): boolean {
  const tabId = useTabId();
  const activeTabLoc = useActiveTabLocation();
  const routePathname = useRouterState({ select: (s) => s.location.pathname });
  const pathname =
    isDesktopShell() && tabId === BROWSER_TAB_ID && hasActiveTabRouterAdapter()
      ? activeTabLoc.pathname
      : routePathname;
  return pathname.startsWith('/chat') || pathname.startsWith('/files/');
}
