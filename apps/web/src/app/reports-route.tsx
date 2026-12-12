import { useLocation } from '@tanstack/react-router';

import { ReportsAccessPage } from '../features/reports/pages/reports-access-page.js';
import { ReportsWorkspacePage } from '../features/reports/pages/reports-workspace-page.js';

/**
 * Единый роут-контейнер раздела «Отчёты» (`/reports/*`, #1466):
 * маршрутизирует вкладки `Общие` (`/reports/shared`), `Мои отчёты` (`/reports/my`),
 * `Шаблоны` (`/reports/templates`) и `Права доступа` (`/reports/access`) без
 * размонтирования рабочего дерева при переключении отчётов.
 */
export function ReportsRoute() {
  const pathname = useLocation({ select: (l) => l.pathname });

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
