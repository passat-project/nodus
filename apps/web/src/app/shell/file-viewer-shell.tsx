import { Suspense, useLayoutEffect } from 'react';
import { Outlet } from '@tanstack/react-router';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { MobileChatLayout } from '../../shared/chat/chat-layout.js';
import { useIsMobile } from '../../shared/lib/use-mobile.js';
import { AppToaster } from './app-toaster.js';
import { useShellStore } from './shell-store.js';

function FileShellFallback() {
  return (
    <div className="flex h-full flex-col gap-4 p-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="w-full flex-1" />
    </div>
  );
}

/**
 * Облегчённый каркас браузерной вкладки отдельного документа (`/files/$fileId`, #2012):
 * монтируется вместо `WorkspaceAppShell`, чтобы открытый в отдельной вкладке браузера
 * документ НЕ поднимал лишнее Socket.IO-соединение, не запускал прогрев чанков и
 * 6 фоновых счётчиков, и не перехватывал `Ctrl+K`/`Ctrl+J` в пустоту.
 */
export function FileViewerShell() {
  const theme = useShellStore((s) => s.theme);
  const isMobile = useIsMobile();

  // Флаг смонтированной оболочки на `<html>` — синхронно с `WorkspaceAppShell`.
  useLayoutEffect(() => {
    document.documentElement.dataset.appShell = '1';
    return () => {
      delete document.documentElement.dataset.appShell;
    };
  }, []);

  return (
    <MobileChatLayout value={isMobile}>
      <TooltipProvider>
        <div
          data-app-shell-root=""
          data-file-viewer-shell="true"
          className={cn('flex flex-col overflow-hidden bg-card', isMobile ? 'h-dvh' : 'h-screen')}
        >
          <div id="content" className="relative flex min-h-0 flex-1 flex-col">
            <Suspense fallback={<FileShellFallback />}>
              <Outlet />
            </Suspense>
          </div>
        </div>
        <AppToaster theme={theme} isMobile={isMobile} />
      </TooltipProvider>
    </MobileChatLayout>
  );
}
