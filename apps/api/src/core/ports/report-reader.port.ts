import type { AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/** Токен DI для чтения метаданных и видимости отчётов из модуля `projects` (ADR-0012, I3/I6). */
export const REPORT_READER = Symbol('REPORT_READER');

/**
 * Порт чтения отчётов для валидации и фильтрации вкладок `kind = 'report'` в типах и
 * карточках проектов (#1466). Реализуется модулем `ReportsPortsModule`.
 */
export interface ReportReader {
  /** Проверяет, существует ли шаблон отчёта с `scopeKind = 'project'` (для сохранения `defaultTabs`). */
  existsProjectReport(reportId: string, tx?: TransactionClient): Promise<boolean>;

  /** Возвращает множество ID отчётов из `reportIds`, видимых пользователю `actor` (с учётом флага `reports`). */
  filterVisibleReportIds(reportIds: readonly string[], actor: AuthUser): Promise<Set<string>>;
}
