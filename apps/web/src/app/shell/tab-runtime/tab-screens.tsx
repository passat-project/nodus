import { useRouter } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { queryClient } from '../../../shared/lib/query-client.js';
import { useTabId } from '../../../shared/lib/tab-context.js';

/**
 * Экран ошибки отдельной вкладки десктопа (#1992): рендерится внутри мягкой рамы
 * без дублирования `ShellPanel`, не ломает соседние вкладки и позволяет
 * полностью перемонтировать только упавшую вкладку кнопкой «Обновить вкладку».
 */
export function TabErrorScreen({ error }: { error: unknown }) {
  console.error('[tab-router]', error);
  const tabId = useTabId();

  const handleReload = () => {
    usePortalTabsStore.getState().bumpReloadNonce(tabId);
    void queryClient.invalidateQueries();
  };

  const handleGoHome = () => {
    const store = usePortalTabsStore.getState();
    store.syncHistoryFromRouter(tabId, ['/home'], 0, '/home');
    store.setTabTitle(tabId, undefined);
    store.bumpReloadNonce(tabId);
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-soft-frame
        className="frame-shadow mt-2 mb-2 ml-2 flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-2xl bg-card p-8 text-center"
      >
        <h1 className="text-xl font-semibold text-balance text-foreground">
          {ui.desktop.tabErrorTitle}
        </h1>
        <p className="max-w-md text-sm text-muted-foreground">{ui.desktop.tabErrorHint}</p>
        <div className="flex gap-2">
          <Button type="button" onClick={handleReload}>
            {ui.desktop.tabReloadAction}
          </Button>
          <Button type="button" variant="outline" onClick={handleGoHome}>
            {ui.common.backHome}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Экран 404 отдельной вкладки десктопа (#1992): живёт внутри мягкой рамы без
 * второго `ShellPanel` и возвращает вкладку на `/home` замещающим переходом.
 */
export function TabNotFoundScreen() {
  const router = useRouter();
  const tabId = useTabId();

  const handleGoHome = () => {
    usePortalTabsStore.getState().setTabTitle(tabId, undefined);
    void router.navigate({ to: '/home', replace: true });
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-soft-frame
        className="frame-shadow mt-2 mb-2 ml-2 flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-2xl bg-card p-8 text-center"
      >
        <h1 className="text-xl font-semibold text-balance text-foreground">
          {ui.common.notFoundTitle}
        </h1>
        <p className="max-w-md text-sm text-muted-foreground">{ui.common.notFoundDescription}</p>
        <div className="flex gap-2">
          <Button type="button" onClick={handleGoHome}>
            {ui.common.backHome}
          </Button>
        </div>
      </div>
    </div>
  );
}
