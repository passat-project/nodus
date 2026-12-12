import { useLocation } from '@tanstack/react-router';

import { ReportsAccessPage } from '../features/reports/pages/reports-access-page.js';
import { ReportsWorkspacePage } from '../features/reports/pages/reports-workspace-page.js';
import { reportsAvailableForModules } from '../shared/api/reports-available.js';
import { useAuthStore } from '../shared/auth-store.js';
import { NotFoundScreen } from './shell/system-screens.js';

/**
 * Единый роут-контейнер раздела «Отчёты» (`/reports/*`, #1466):
 * проверяет фичефлаг `reports` (I10 → `NotFoundScreen` при выключенном модуле) и
 * маршрутизирует вкладки `Общие`, `Мои отчёты`, `Шаблоны` и `Права доступа` без
 * размонтирования рабочего дерева при переключении отчётов.
 */
export function ReportsRoute() {
  const pathname = useLocation({ select: (l) => l.pathname });
  const modules = useAuthStore((s) => s.user?.modules);

  if (!reportsAvailableForModules(modules)) {
    return <NotFoundScreen />;
  }

  if (pathname === '/reports/access' || pathname.startsWith('/reports/access/')) {
    return <ReportsAccessPage />;
  }

  const parts = pathname.split('/').filter(Boolean);
  const sub = parts[1];
  const reportId = parts[2];

  if (sub === 'my') {
    return <ReportsWorkspacePage section="personal" selectedReportId={reportId} />;
  }
  if (sub === 'templates') {
    return <ReportsWorkspacePage section="templates" selectedReportId={reportId} />;
  }
  return <ReportsWorkspacePage section="shared" selectedReportId={reportId} />;
}
