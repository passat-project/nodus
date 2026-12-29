import { Activity, Suspense, useCallback, useState } from 'react';
import { Outlet, RouterProvider } from '@tanstack/react-router';
import { SHELL_PANEL_HEIGHT } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { OverlayScope } from '@nodus/ui/lib/overlay-scope';
import { PortalContainerProvider } from '@nodus/ui/lib/portal-container';

import { ProjectCreateHost } from '../../../features/projects/components/project-create-host.js';
import {
  usePortalTabsStore,
  type PortalTab,
} from '../../../features/portal-tabs/model/tabs-store.js';
import { ChatDialogHosts } from '../../../shared/chat/dialog-hosts.js';
import { NumberConfirmHost } from '../../../shared/custom-fields/number-confirm.js';
import { SurfaceVisibilityProvider } from '../../../shared/lib/surface-visibility.js';
import { TabContextProvider, useIsTabActive, useTabId } from '../../../shared/lib/tab-context.js';
import { TaskCreateHost } from '../../../shared/tasks/task-create-host.js';
import { TypeSettingsHost } from '../../type-settings-host.js';
import { CardStackHost } from '../card-stack-host.js';
import { TopBar } from '../top-bar.js';
import { useCardStack } from '../use-card-stack.js';
import { getOrCreateTabRouter } from './desktop-tabs-runtime.js';

/** Плейсхолдер ленивой подгрузки чанка раздела внутри отдельной вкладки. */
function TabShellFallback() {
  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="w-full flex-1" />
    </div>
  );
}

/**
 * Каркас содержимого одной живой вкладки десктопа (компонент `tabRootRoute`):
 * рендерит собственную мягкую раму, `TopBar`, скролл-корень (`<Outlet />`)
 * и изолированный стек карточек `CardStackHost` (Р1, #1992).
 * Единственный `#content` и `[data-active-tab="true"]` в DOM принадлежат активной вкладке (Р13).
 */
export function TabShellFrame() {
  const tabId = useTabId();
  const isActive = useIsTabActive();
  const cardStack = useCardStack();
  const isFilePage = usePortalTabsStore(
    (s) => s.tabs.find((t) => t.id === tabId)?.url.startsWith('/files/') ?? false,
  );

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-soft-frame={isFilePage ? undefined : ''}
        className={
          isFilePage
            ? 'relative flex min-h-0 flex-1 flex-col overflow-hidden bg-card'
            : 'frame-shadow relative mt-2 mb-2 ml-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card'
        }
      >
        {isFilePage ? null : <TopBar />}
        <div
          id={isActive ? 'content' : undefined}
          data-tab-content-root={tabId}
          data-active-tab={isActive ? 'true' : undefined}
          className="relative flex min-h-0 flex-1 flex-col"
        >
          {/* Карточки и скрытие вкладки накрывают поверхность раздела (ADR-0009, #1992). */}
          <SurfaceVisibilityProvider visible={isActive && cardStack.length === 0}>
            <Suspense fallback={<TabShellFallback />}>
              <Outlet />
            </Suspense>
          </SurfaceVisibilityProvider>
        </div>
      </div>
      {/* Изолированный стек карточек `?cards=` и 5 per-tab диалог-хостов вкладки (Р1, Р3 #1992). */}
      <CardStackHost />
      <ChatDialogHosts />
      <TaskCreateHost />
      <TypeSettingsHost />
      <ProjectCreateHost />
      <NumberConfirmHost />
    </div>
  );
}

/**
 * Оболочка одной «тёплой» вкладки в React 19.3 `<Activity>` (#1992):
 * - внешние провайдеры (`TabContext`, `OverlayScope`, `SurfaceVisibility`, `PortalContainer`)
 *   размещены СТРОГО ДО `<RouterProvider router={tabRouter} />` (Р1);
 * - `portalNode` фиксируется защёлкой (`if (node) setPortalNode(node)`), чтобы при скрытии
 *   `<Activity>` Radix-порталы не перепрыгивали в `document.body`;
 * - оба корневых элемента (`data-tab-pane` и `data-tab-portal`) лежат внутри `<Activity>` и
 *   получают `data-tab-hidden="true"` + `inert` при `!isActive` (Р4).
 */
export function TabShellPane({
  tab,
  isActive,
  reloadNonce,
}: {
  tab: PortalTab;
  isActive: boolean;
  reloadNonce: number;
}) {
  const [portalNode, setPortalNode] = useState<HTMLElement | null>(null);
  const capturePortalNode = useCallback((node: HTMLDivElement | null) => {
    if (node) setPortalNode(node);
  }, []);

  const tabRouter = getOrCreateTabRouter(tab.id, TabShellFrame);

  return (
    <Activity key={`${tab.id}:${reloadNonce}`} mode={isActive ? 'visible' : 'hidden'}>
      <div
        data-tab-pane={tab.id}
        data-tab-hidden={isActive ? undefined : 'true'}
        inert={!isActive || undefined}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <TabContextProvider tabId={tab.id} isActive={isActive}>
          <OverlayScope active={isActive}>
            <SurfaceVisibilityProvider visible={isActive}>
              <PortalContainerProvider container={portalNode}>
                <RouterProvider router={tabRouter} />
              </PortalContainerProvider>
            </SurfaceVisibilityProvider>
          </OverlayScope>
        </TabContextProvider>
      </div>
      <div
        ref={capturePortalNode}
        data-tab-portal={tab.id}
        data-tab-hidden={isActive ? undefined : 'true'}
        inert={!isActive || undefined}
        style={{
          top: SHELL_PANEL_HEIGHT,
          ['--tab-portal-top' as string]: `${SHELL_PANEL_HEIGHT}px`,
        }}
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[70] isolate"
      />
    </Activity>
  );
}
