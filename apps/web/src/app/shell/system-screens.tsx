import { useCallback, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@nodus/ui/components/button';
import { PortalContainerProvider } from '@nodus/ui/lib/portal-container';
import { ui } from '@nodus/contracts';

import { usePortalTabsStore } from '../../features/portal-tabs/model/tabs-store.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { useRemoveBootSplash } from '../boot-splash.js';
import { ShellPanel } from './shell-panel.js';

/**
 * Сбрасывает активную вкладку оболочки на `/home` перед выходом «На главную»
 * (#1290): разрывает петлю, когда активная вкладка хранит удалённый или
 * падающий адрес и контроллер после монтирования AppShell вернул бы сюда снова.
 * В браузере вкладок нет — вызов безопасный no-op.
 */
function resetActiveTabToHome(): void {
  usePortalTabsStore.getState().replaceActiveUrl('/home');
}

/**
 * Рамка корневого системного экрана (вне `AppShell`): в десктоп-оболочке
 * оставляет верхнюю панель окна `ShellPanel` (как `LoginPage`, #1038, #1290),
 * чтобы безрамочное окно не теряло кнопки окна, drag-зону и меню сервера.
 */
function RootSystemFrame({ children }: { children: React.ReactNode }) {
  const [globalOverlayNode, setGlobalOverlayNode] = useState<HTMLElement | null>(null);
  const captureGlobalOverlay = useCallback((node: HTMLDivElement | null) => {
    if (node) setGlobalOverlayNode(node);
  }, []);
  if (!isDesktopShell()) return <>{children}</>;
  return (
    <PortalContainerProvider container={globalOverlayNode}>
      <div className="flex min-h-screen flex-col bg-background">
        <ShellPanel />
        <div className="flex flex-1 flex-col">{children}</div>
      </div>
      <div
        ref={captureGlobalOverlay}
        data-global-overlay=""
        className="pointer-events-none fixed inset-0 z-[90] isolate"
      />
    </PortalContainerProvider>
  );
}

/**
 * Системные экраны роутера (аудит #45: голые «Not Found»/«Something went
 * wrong!» на английском, тупик без выхода): единый узел-стиль, русский текст
 * из i18n (I15), выход на главную. Ошибка в консоль — для диагностики;
 * пользователю — без технического текста.
 */
function SystemScreen({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  // Экран заменяет корневую рамку — стартовую заставку снимать некому, кроме него.
  useRemoveBootSplash();
  return (
    <div className="flex h-full min-h-[50vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-xl font-semibold text-balance text-foreground">{title}</h1>
      <p className="max-w-md text-sm text-muted-foreground">{description}</p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

export function RouterErrorScreen({ error }: { error: unknown }) {
  // Техподробности — в консоль (traceId/correlation), не на экран (вердикт #45).
  console.error('[router]', error);
  return (
    <SystemScreen title={ui.common.errorTitle} description={ui.common.errorDescription}>
      <Button onClick={() => window.location.reload()}>{ui.common.reload}</Button>
      <Button variant="outline" asChild>
        <Link to="/" onClick={resetActiveTabToHome}>
          {ui.common.backHome}
        </Link>
      </Button>
    </SystemScreen>
  );
}

export function NotFoundScreen() {
  return (
    <SystemScreen title={ui.common.notFoundTitle} description={ui.common.notFoundDescription}>
      <Button asChild>
        <Link to="/" onClick={resetActiveTabToHome}>
          {ui.common.backHome}
        </Link>
      </Button>
    </SystemScreen>
  );
}

/** Корневой экран ошибки роутера (вне `AppShell`): в оболочке с `ShellPanel`. */
export function RootRouterErrorScreen({ error }: { error: unknown }) {
  return (
    <RootSystemFrame>
      <RouterErrorScreen error={error} />
    </RootSystemFrame>
  );
}

/** Корневой экран 404 (вне `AppShell`): в оболочке с `ShellPanel`. */
export function RootNotFoundScreen() {
  return (
    <RootSystemFrame>
      <NotFoundScreen />
    </RootSystemFrame>
  );
}
