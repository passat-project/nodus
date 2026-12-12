import { REPORT_AUDIENCE_EVENTS, REPORT_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const REPORT_EVENTS_SET = new Set<string>(REPORT_AUDIENCE_EVENTS);

/**
 * Инвалидация кэша модуля «Отчёты» по WS-событиям (#1466):
 * деревья и плоские списки пикеров обновляются в ярусе `list` (debounce),
 * карточка отчёта — точечно (или все карточки при изменении папок), а правила
 * доступа `shares` — строго при `report.access_changed` (без лишних 403/штормов).
 */
export function pushReportKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!REPORT_EVENTS_SET.has(type)) return false;
  batcher.push(reportKeys.trees(), 'list');
  batcher.push(reportKeys.lists(), 'list');
  if (type === REPORT_EVENTS.FOLDER_CHANGED) {
    batcher.push(reportKeys.details(), 'list');
  }
  const reportId = typeof payload.reportId === 'string' ? payload.reportId : null;
  if (reportId) {
    batcher.push(reportKeys.detail(reportId), 'feed');
    if (type === REPORT_EVENTS.ACCESS_CHANGED) {
      batcher.push(reportKeys.shares(reportId), 'feed');
    }
  }
  return true;
}
