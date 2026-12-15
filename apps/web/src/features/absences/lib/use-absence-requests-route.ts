import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { Absence, AbsenceRequestItem, AbsenceRequestsTab } from '@nodus/contracts';

import type { FilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { AbsenceDialogMode } from '../components/absence-dialog.js';
import type { AbsenceViewState } from './absence-view-state.js';
import type { TimelineGroup } from './timeline-rows.js';

export interface AbsenceRequestsDialogState {
  open: boolean;
  tab?: AbsenceRequestsTab;
  requestId?: string;
}

/**
 * Управление окнами «Заявки» и «Настройки» на странице отсутствий (#1485):
 * - синхронизирует deep-link `?requests=inbox|mine&requestId=<id>` из уведомлений
 *   и очищает query при закрытии окна;
 * - реализует переход «На график» (смена периода, отдела и скролл к строке сотрудника);
 * - подготавливает предзаполнение «Подать заново» для отклонённой заявки.
 */
export function useAbsenceRequestsRoute({
  search,
  toolbar,
  groups,
  setView,
  setDialog,
  isMobile = false,
}: {
  search: Record<string, unknown>;
  toolbar: FilterWorkspaceState;
  groups: readonly TimelineGroup[];
  setView: (patch: Partial<AbsenceViewState>, opts?: { clearRequests?: boolean }) => void;
  setDialog: (mode: AbsenceDialogMode | null) => void;
  isMobile?: boolean;
}) {
  const navigate = useNavigate();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [requestsDialog, setRequestsDialog] = useState<AbsenceRequestsDialogState>({ open: false });
  const [scrollToUserId, setScrollToUserId] = useState<string | null>(null);

  const urlRequests =
    search.requests === 'inbox' || search.requests === 'mine'
      ? (search.requests as AbsenceRequestsTab)
      : undefined;
  const urlRequestId =
    typeof search.requestId === 'string' && search.requestId ? search.requestId : undefined;

  useEffect(() => {
    if (!urlRequests && !urlRequestId) return;
    setRequestsDialog({ open: true, tab: urlRequests, requestId: urlRequestId });
  }, [urlRequests, urlRequestId]);

  const openRequestsDialog = useCallback(() => {
    setRequestsDialog({ open: true });
  }, []);

  const closeRequestsDialog = useCallback(() => {
    setRequestsDialog({ open: false });
    if (urlRequests || urlRequestId) {
      void navigate({
        to: '/company',
        replace: true,
        search: (prev) => {
          const next = { ...(prev as Record<string, unknown>) };
          delete next.requests;
          delete next.requestId;
          return next;
        },
      });
    }
  }, [navigate, urlRequests, urlRequestId]);

  // Скроллим график к сотруднику после нажатия «На график» в окне «Заявки».
  // Если строка отсутствует после обновления `groups` (активен фильтр поиска), сбрасываем цель,
  // чтобы прокрутка не сработала неожиданно позже.
  useEffect(() => {
    if (!scrollToUserId) return;
    const row = document.querySelector<HTMLElement>(`[data-absence-row="${scrollToUserId}"]`);
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setScrollToUserId(null);
    } else if (groups.length > 0) {
      setScrollToUserId(null);
    }
  }, [scrollToUserId, groups]);

  const handleGoToTimeline = useCallback(
    (item: AbsenceRequestItem) => {
      setRequestsDialog({ open: false });
      const currentDept = toolbar.filters.department;
      if (typeof currentDept === 'string' && currentDept !== item.departmentId) {
        toolbar.setFilter('department', item.departmentId ?? undefined);
      }
      // Единый атомарный navigate: одновременно очищает requests/requestId и переводит график на дату.
      setView(
        { anchor: item.absence.startDate, plan: false, scale: 'month' },
        { clearRequests: true },
      );
      if (!isMobile) setScrollToUserId(item.absence.userId);
    },
    [toolbar, setView, isMobile],
  );

  const handleResubmit = useCallback(
    (absence: Absence) => {
      setDialog({
        kind: 'create',
        prefill: {
          userId: absence.userId,
          type: absence.type,
          status: 'planned',
          startDate: absence.startDate,
          endDate: absence.endDate ?? undefined,
          startTime: absence.startTime ?? undefined,
          endTime: absence.endTime ?? undefined,
          substituteId: absence.substitute?.id ?? null,
          comment: absence.comment ?? '',
        },
      });
    },
    [setDialog],
  );

  return {
    requestsDialog,
    openRequestsDialog,
    closeRequestsDialog,
    settingsOpen,
    setSettingsOpen,
    handleGoToTimeline,
    handleResubmit,
  };
}
