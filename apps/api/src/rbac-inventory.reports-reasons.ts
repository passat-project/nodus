const HOME_BI_RLS =
  'BI-данные Главной (#1466): провайдеры считают виджеты, схему и экспорт строго под Viewer-Scoped RLS текущего сотрудника';
const REPORT_ACL_VIEW =
  'просмотр отчёта/дерева/виджетов/экспорта (#1466): фичефлаг reports + ReportsAccessService.assertCanView (404 без оракула) и Viewer-Scoped RLS';
const REPORT_ACL_WRITE =
  'создание/правка/удаление/медиа отчёта (#1466): фичефлаг reports + ReportsAccessService (assertCanCreateInSection/assertCanEdit/assertCanDelete)';
const REPORT_ACL_SHARE =
  'управление правилами доступа report_shares (#1466, C6/C8): фичефлаг reports + ReportsAccessService.assertCanShare (только владелец/manage_shared/manage_all)';
const REPORT_FOLDER_ACL =
  'дерево папок отчётов (#1466): фичефлаг reports + ReportFoldersService (личный раздел — владелец, shared/templates — reports.manage_shared/manage_all)';

/**
 * Осознанные маршруты без плоского `@RequirePermissions` для Главной v2 и модуля «Отчёты» (#1466):
 * права проверяются в доменных сервисах (`ReportsAccessService`, `ReportFoldersService`, Viewer-Scoped RLS).
 */
export const REPORTS_WITHOUT_PERMISSION: Record<string, string> = {
  'POST /home/dashboard/export.xlsx': HOME_BI_RLS,
  'GET /home/builder/schema': HOME_BI_RLS,
  'POST /home/widgets/drilldown': HOME_BI_RLS,
  'POST /reports/folders': REPORT_FOLDER_ACL,
  'PATCH /reports/folders/:id': REPORT_FOLDER_ACL,
  'DELETE /reports/folders/:id': REPORT_FOLDER_ACL,
  'GET /reports/tree': REPORT_ACL_VIEW,
  'GET /reports/builder/schema': REPORT_ACL_VIEW,
  'GET /reports': REPORT_ACL_VIEW,
  'GET /reports/:id': REPORT_ACL_VIEW,
  'GET /reports/:id/usage': REPORT_ACL_WRITE,
  'POST /reports/:id/widgets/query': REPORT_ACL_VIEW,
  'POST /reports/:id/widgets/drilldown': REPORT_ACL_VIEW,
  'POST /reports/:id/export.xlsx': REPORT_ACL_VIEW,
  'POST /reports': REPORT_ACL_WRITE,
  'PATCH /reports/:id': REPORT_ACL_WRITE,
  'DELETE /reports/:id': REPORT_ACL_WRITE,
  'PUT /reports/:id/document': REPORT_ACL_WRITE,
  'GET /reports/:id/shares': REPORT_ACL_SHARE,
  'PUT /reports/:id/shares': REPORT_ACL_SHARE,
  'POST /reports/:id/favorite': REPORT_ACL_VIEW,
  'DELETE /reports/:id/favorite': REPORT_ACL_VIEW,
  'POST /reports/:id/media': REPORT_ACL_WRITE,
};
