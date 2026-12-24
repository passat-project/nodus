import type { QueryClient } from '@tanstack/react-query';
import { REPORT_AUDIENCE_EVENTS, REPORT_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import { clearDashboardDraft } from '../dashboard/model/dashboard-editor-draft.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const REPORT_EVENTS_SET = new Set<string>(REPORT_AUDIENCE_EVENTS);

/**
 * Инвалидация кэша модуля «Отчёты» по WS-событиям (#1466):
 * деревья и плоские списки пикеров обновляются в ярусе `list` (debounce),
 * карточка отчёта — точечно (или все карточки при изменении папок), правила
 * доступа `shares` — строго при `report.access_changed`, а при удалении отчёта
 * его локальный кэш и черновик удаляются синхронно без лишнего 404-рефетча.
 */
export function pushReportKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
  queryClient?: QueryClient,
): boolean {
  if (!REPORT_EVENTS_SET.has(type)) return false;
  batcher.push(reportKeys.trees(), 'list');
  batcher.push(reportKeys.lists(), 'list');
  if (type === REPORT_EVENTS.FOLDER_CHANGED) {
    batcher.push(reportKeys.details(), 'list');
  }
  const reportId = typeof payload.reportId === 'string' ? payload.reportId : null;
  if (reportId) {
    if (type === REPORT_EVENTS.DELETED) {
      // Неактивные кэши удаляем сразу без 404-шторма; активные наблюдатели
      // (открытая вкладка/диалог) инвалидируем точечно, чтобы экран обновился без F5.
      queryClient?.removeQueries({ queryKey: reportKeys.detail(reportId), type: 'inactive' });
      queryClient?.removeQueries({ queryKey: reportKeys.shares(reportId), type: 'inactive' });
      queryClient?.removeQueries({ queryKey: reportKeys.usage(reportId), type: 'inactive' });
      if (queryClient) {
        void queryClient.invalidateQueries({
          queryKey: reportKeys.detail(reportId),
          refetchType: 'active',
        });
        void queryClient.invalidateQueries({
          queryKey: reportKeys.shares(reportId),
          refetchType: 'active',
        });
        void queryClient.invalidateQueries({
          queryKey: reportKeys.usage(reportId),
          refetchType: 'active',
        });
      }
      clearDashboardDraft(reportId);
      return true;
    }
    batcher.push(reportKeys.detail(reportId), 'feed');
    if (type === REPORT_EVENTS.ACCESS_CHANGED) {
      batcher.push(reportKeys.shares(reportId), 'feed');
    }
  }
  return true;
}
