import { useCallback, useEffect, useRef, useState } from 'react';
import { SHELL_PANEL_HEIGHT } from '@nodus/contracts';
import { PortalContainerProvider } from '@nodus/ui/lib/portal-container';

import type { PortalTab } from '../../../features/portal-tabs/model/tabs-store.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { AttachmentViewer } from '../../../shared/files/attachment-viewer.js';
import { closeAllTabViewers, useViewerStore } from '../../../shared/files/viewer-store.js';
import { sectionFromPathname } from '../../../shared/lib/close-on-section-change.js';
import { TabContextProvider } from '../../../shared/lib/tab-context.js';
import { isTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { EDGE_W_COLLAPSED } from '../right-rail.js';
import { getExistingTabRouter } from './desktop-tabs-runtime.js';

/**
 * Keep-alive хост просмотрщика документов (ONLYOFFICE, PDF, медиа) для десктопа (Р5 #1992).
 *
 * Монтируется ВНЕ React `<Activity>` в `DesktopWorkspaceShell`: при переключении
 * вкладок скрытые слоты получают `visibility: hidden`, `zIndex: -1`, `inert` и
 * `data-tab-hidden="true"` БЕЗ `display: none` и БЕЗ размонтирования iframe ONLYOFFICE.
 * Возврат на вкладку с открытым документом происходит за 0 мс с сохранением позиции и
 * режима правки; видео и аудио-вложения при скрытии ставятся на паузу (`isTabActive=false`).
 * При смене прав пользователя (`permissions`) просмотрщики всех вкладок закрываются (И1).
 */
export function TabViewerKeepAliveHost({
  warmTabs,
  activeId,
  reloadNonce,
}: {
  warmTabs: readonly PortalTab[];
  activeId: string | null;
  reloadNonce: Readonly<Record<string, number>>;
}) {
  const permissionsKey = useAuthStore((s) => s.user?.permissions.join(',') ?? '');
  const prevPermissionsRef = useRef(permissionsKey);

  // Смена набора прав (например, отзыв доступа к проекту/файлу) немедленно
  // закрывает просмотрщики во всех вкладках, включая фоновые (И1 / Р5).
  useEffect(() => {
    if (prevPermissionsRef.current !== permissionsKey) {
      prevPermissionsRef.current = permissionsKey;
      closeAllTabViewers();
    }
  }, [permissionsKey]);

  return (
    <>
      {warmTabs.map((tab) => (
        <TabViewerSlot
          key={`${tab.id}:${reloadNonce[tab.id] ?? 0}`}
          tab={tab}
          isActive={tab.id === activeId}
        />
      ))}
    </>
  );
}

/** Изолированный keep-alive слот просмотрщика одной «тёплой» вкладки со своим `PortalContainer`. */
function TabViewerSlot({ tab, isActive }: { tab: PortalTab; isActive: boolean }) {
  const [hostNode, setHostNode] = useState<HTMLElement | null>(null);
  const captureHostNode = useCallback((node: HTMLDivElement | null) => {
    if (node) setHostNode(node);
  }, []);

  const pathname = tab.url.split('?')[0] ?? '/';
  const tabStripW = pathname.startsWith('/chat') ? 0 : EDGE_W_COLLAPSED;

  // Отслеживаем смену раздела ВНУТРИ этой конкретной вкладки (не переключение между вкладками):
  // если открыт обычный просмотр (не редактирование ONLYOFFICE) — закрываем вьюер при уходе.
  const prevSectionRef = useRef(sectionFromPathname(pathname));
  useEffect(() => {
    const router = getExistingTabRouter(tab.id);
    if (!router) return;
    prevSectionRef.current = sectionFromPathname(router.state.location.pathname);
    return router.subscribe('onResolved', ({ toLocation }) => {
      const nextSection = sectionFromPathname(toLocation.pathname);
      if (nextSection === prevSectionRef.current) return;
      prevSectionRef.current = nextSection;
      if (isTabDirty(tab.id)) return;
      const store = useViewerStore.forTab(tab.id);
      if (store.getState().target !== null) {
        store.getState().close();
      }
    });
  }, [tab.id]);

  return (
    <>
      <div
        ref={captureHostNode}
        data-tab-viewer-slot={tab.id}
        data-tab-hidden={isActive ? undefined : 'true'}
        inert={!isActive || undefined}
        style={{
          top: SHELL_PANEL_HEIGHT,
          visibility: isActive ? 'visible' : 'hidden',
          zIndex: isActive ? 80 : -1,
        }}
        className="pointer-events-none fixed inset-x-0 bottom-0 isolate"
      />
      <TabContextProvider tabId={tab.id} isActive={isActive}>
        <PortalContainerProvider container={hostNode}>
          <AttachmentViewer manageSectionClose={false} stripW={tabStripW} isTabActive={isActive} />
        </PortalContainerProvider>
      </TabContextProvider>
    </>
  );
}
