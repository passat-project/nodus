import { REPORT_AUDIENCE_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const REPORT_EVENTS_SET = new Set<string>(REPORT_AUDIENCE_EVENTS);

/**
 * Инвалидация кэша модуля «Отчёты» по WS-событиям (#1466):
 * перечитывает дерево папок/отчётов, плоские списки пикеров и карточку
 * изменённого отчёта без перезагрузки страницы (F5).
 */
export function pushReportKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!REPORT_EVENTS_SET.has(type)) return false;
  batcher.push(reportKeys.trees(), 'feed');
  batcher.push(reportKeys.lists(), 'feed');
  const reportId = typeof payload.reportId === 'string' ? payload.reportId : null;
  if (reportId) {
    batcher.push(reportKeys.detail(reportId), 'feed');
    batcher.push(reportKeys.shares(reportId), 'feed');
  }
  return true;
}
