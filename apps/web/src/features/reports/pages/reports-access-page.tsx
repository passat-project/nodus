import { useNavigate } from '@tanstack/react-router';

import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { useElementWidthBelow } from '../../../shared/ui/use-element-width.js';
import {
  REPORTS_COMPACT_MAX_WIDTH,
  ReportsCompactBar,
  type ReportsNavSection,
} from '../components/reports-compact-nav.js';

/** Маршруты разделов «Отчётов» для компактной панели на узком экране (#1869). */
const SECTION_ROUTES: Record<Exclude<ReportsNavSection, 'access'>, string> = {
  personal: '/reports/my',
  shared: '/reports/shared',
  templates: '/reports/templates',
};

/**
 * Полноширинная вкладка «Права доступа» раздела «Отчёты» (`/reports/access`, #1466).
 * На узкой рабочей зоне (< 960 px, включая телефон) показывает компактную панель
 * переключения разделов, чтобы пользователь не застревал без возврата к отчётам (#1869).
 */
export function ReportsAccessPage() {
  const navigate = useNavigate();
  const { ref: rootRef, below: compactLayout } =
    useElementWidthBelow<HTMLDivElement>(REPORTS_COMPACT_MAX_WIDTH);

  /** Переход из компактной панели на выбранный раздел «Отчётов». */
  const handleSelectSection = (next: ReportsNavSection) => {
    if (next === 'access') return;
    void navigate({ to: SECTION_ROUTES[next] });
  };

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
      {compactLayout ? (
        <ReportsCompactBar section="access" onSelectSection={handleSelectSection} />
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <ModuleAccessMatrix module="reports" />
      </div>
    </div>
  );
}
