import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';

/** Полноширинная вкладка «Права доступа» раздела «Отчёты» (`/reports/access`, #1466). */
export function ReportsAccessPage() {
  return <ModuleAccessMatrix module="reports" />;
}
