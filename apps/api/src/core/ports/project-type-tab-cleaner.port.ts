import type { TransactionClient } from '../database/transaction-runner.js';

/** Токен DI для проверки и синхронной чистки ссылок на шаблоны отчётов в типах проектов (ADR-0012, I3/I6). */
export const PROJECT_TYPE_TAB_CLEANER = Symbol('PROJECT_TYPE_TAB_CLEANER');

/** Краткая запись типа проекта, в котором закреплён шаблон отчёта. */
export interface ProjectTypeReportUsage {
  readonly id: string;
  readonly name: string;
}

/**
 * Порт взаимодействия `ReportsModule` → `ProjectsModule` (#1466):
 * - показ привязок шаблона перед удалением (`GET /reports/:id/usage`);
 * - синхронная чистка `project_types.default_tabs_json` под `SELECT ... FOR UPDATE` при удалении шаблона.
 */
export interface ProjectTypeTabCleaner {
  /** Возвращает типы проектов, у которых в `default_tabs_json` закреплён данный `reportId`. */
  findTypesUsingReport(reportId: string): Promise<ProjectTypeReportUsage[]>;

  /**
   * Удаляет все вкладки `source.kind === 'report' && source.reportId === reportId` из
   * `project_types.default_tabs_json` в рамках переданной транзакции под `FOR UPDATE`
   * и публикует `PROJECT_EVENTS.TYPE_CHANGED` из модуля-владельца `projects`.
   */
  removeReportFromProjectTypes(
    reportId: string,
    tx: TransactionClient,
    actorId?: string,
  ): Promise<string[]>;
}
