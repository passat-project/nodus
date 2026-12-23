import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Permission,
  ui,
  type Absence,
  type AbsenceRequestItem,
  type AbsenceRequestsRange,
  type AbsenceRequestsStatusFilter,
  type AbsenceRequestsTab,
  type PlannableAbsenceType,
  type VacationAdjust,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { useAbsenceCounters } from '../../../shared/api/absence-counters.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import {
  useAbsenceRequests,
  useApproveAbsence,
  useMarkAbsenceRequestsSeen,
  useRejectAbsence,
} from '../api/absence-requests-api.js';
import { useDeleteAbsence } from '../api/absences-api.js';
import type { RejectDraft, SickApproveDraft } from '../components/absence-request-row.js';
import { useAbsenceRequestsSeen } from './use-absence-requests-seen.js';

/** Длительность подсветки строки при переходе по deep-link `requestId`. */
const HIGHLIGHT_DURATION_MS = 2_500;

/**
 * Состояние, фильтры, мутации, deep-link подсветка и авто-прочтение окна «Заявки» (#1485).
 * Вынесено из `AbsenceRequestsDialog` ради соблюдения I5 (≤ 300 строк) и читаемости.
 */
export function useAbsenceRequestsState({
  open,
  initialTab,
  initialRequestId,
  scrollRoot,
}: {
  open: boolean;
  initialTab?: AbsenceRequestsTab;
  initialRequestId?: string;
  scrollRoot: HTMLDivElement | null;
}) {
  const { data: counters } = useAbsenceCounters();
  const hasApprovePermission = useAuthStore(
    (s) => s.user?.permissions?.includes(Permission.ABSENCE_APPROVE) ?? false,
  );
  const canApprove = counters?.canApprove ?? hasApprovePermission;

  const resolveDefaultTab = useCallback(
    (requested?: AbsenceRequestsTab): AbsenceRequestsTab => {
      if (requested === 'inbox' && canApprove) return 'inbox';
      if (requested === 'mine') return 'mine';
      return canApprove ? 'inbox' : 'mine';
    },
    [canApprove],
  );

  const defaultStatusFor = (targetTab: AbsenceRequestsTab): AbsenceRequestsStatusFilter =>
    targetTab === 'inbox' ? 'planned' : 'active';

  const [tab, setTab] = useState<AbsenceRequestsTab>(() => resolveDefaultTab(initialTab));
  const [range, setRange] = useState<AbsenceRequestsRange>('all');
  const [status, setStatus] = useState<AbsenceRequestsStatusFilter>(() =>
    initialRequestId ? 'all' : defaultStatusFor(resolveDefaultTab(initialTab)),
  );
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [type, setType] = useState<PlannableAbsenceType | null>(null);
  const [rejectDraft, setRejectDraft] = useState<RejectDraft | null>(null);
  const [sickApproveDraft, setSickApproveDraft] = useState<SickApproveDraft | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [initialUnreadIds, setInitialUnreadIds] = useState<ReadonlySet<string>>(() => new Set());
  const capturedInitialRef = useRef(false);
  const scrolledRequestRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      capturedInitialRef.current = false;
      scrolledRequestRef.current = null;
      setInitialUnreadIds(new Set());
      setHighlightedId(null);
      setRejectDraft(null);
      setSickApproveDraft(null);
      return;
    }
    const nextTab = resolveDefaultTab(initialTab);
    setTab(nextTab);
    setRange('all');
    setStatus(initialRequestId ? 'all' : defaultStatusFor(nextTab));
    setSearch('');
    setDepartmentId(null);
    setType(null);
  }, [open, initialTab, initialRequestId, resolveDefaultTab]);

  const debouncedSearch = useDebouncedValue(search, 250, { immediateWhenEmpty: true });
  const queryParams = useMemo(
    () => ({
      tab,
      range,
      status,
      ...(tab === 'inbox' && departmentId ? { departmentId } : {}),
      ...(tab === 'inbox' && type ? { type } : {}),
      ...(tab === 'inbox' && debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
    }),
    [tab, range, status, departmentId, type, debouncedSearch],
  );

  const requestsQuery = useAbsenceRequests(queryParams, open);
  const approve = useApproveAbsence();
  const reject = useRejectAbsence();
  const markSeen = useMarkAbsenceRequestsSeen();
  const deleteAbsence = useDeleteAbsence();

  const items = useMemo(
    () => requestsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [requestsQuery.data],
  );

  useEffect(() => {
    if (!open || tab !== 'mine' || capturedInitialRef.current || items.length === 0) return;
    capturedInitialRef.current = true;
    const ids = new Set<string>();
    for (const item of items) {
      if (item.unread) ids.add(item.absence.id);
    }
    setInitialUnreadIds(ids);
  }, [open, tab, items]);

  useEffect(() => {
    if (
      !open ||
      !initialRequestId ||
      !scrollRoot ||
      scrolledRequestRef.current === initialRequestId
    )
      return;
    if (!items.some((item) => item.absence.id === initialRequestId)) return;
    scrolledRequestRef.current = initialRequestId;
    setHighlightedId(initialRequestId);
    const node = scrollRoot.querySelector<HTMLElement>(
      `[data-absence-request-row="${initialRequestId}"]`,
    );
    node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [open, initialRequestId, items, scrollRoot]);

  // Автоснятие подсветки вынесено отдельно, чтобы патч `unread: false` не сбрасывал таймер.
  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), HIGHLIGHT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  const unreadMineIds = useMemo(() => {
    const ids = new Set<string>();
    if (tab !== 'mine') return ids;
    for (const item of items) {
      if (item.unread) ids.add(item.absence.id);
    }
    return ids;
  }, [tab, items]);

  const unmarkFailedRef = useRef<(ids: readonly string[]) => void>(() => {});
  const handleMarkSeenBatch = useCallback(
    (ids: string[]) => {
      if (ids.length > 0) {
        markSeen.mutate({ ids }, { onError: () => unmarkFailedRef.current(ids) });
      }
    },
    [markSeen],
  );

  const { registerRow, unmarkFailed } = useAbsenceRequestsSeen({
    enabled: open && tab === 'mine',
    scrollRoot,
    unreadIds: unreadMineIds,
    onMarkSeen: handleMarkSeenBatch,
  });
  unmarkFailedRef.current = unmarkFailed;

  const hasVisibleDraft =
    (rejectDraft !== null && items.some((item) => item.absence.id === rejectDraft.id)) ||
    (sickApproveDraft !== null && items.some((item) => item.absence.id === sickApproveDraft.id));

  const hasFilters =
    range !== 'all' ||
    (tab === 'inbox' ? status !== 'planned' : status !== 'active') ||
    (tab === 'inbox' && (Boolean(search.trim()) || departmentId !== null || type !== null));

  const handleTabChange = (nextTab: AbsenceRequestsTab) => {
    setTab(nextTab);
    setRange('all');
    setStatus(defaultStatusFor(nextTab));
    setRejectDraft(null);
    setSickApproveDraft(null);
    capturedInitialRef.current = false;
    setInitialUnreadIds(new Set());
  };

  const handleStartApprove = (item: AbsenceRequestItem) => {
    setRejectDraft(null);
    if (item.absence.type === 'sick' && item.overlappingVacations.length > 0) {
      const defaultAdjust: VacationAdjust = item.absence.endDate !== null ? 'extend' : 'none';
      setSickApproveDraft({ id: item.absence.id, adjust: defaultAdjust });
      return;
    }
    approve.mutate({ id: item.absence.id });
  };

  const handleConfirmSickApprove = (absenceId: string, adjust: VacationAdjust) => {
    setSickApproveDraft(null);
    approve.mutate({ id: absenceId, body: adjust !== 'none' ? { vacationAdjust: adjust } : {} });
  };

  const handleSubmitReject = (absenceId: string, comment: string) => {
    const trimmed = comment.trim();
    if (!trimmed) return;
    setRejectDraft(null);
    reject.mutate({ id: absenceId, body: { comment: trimmed } });
  };

  const handleWithdraw = (absence: Absence) => {
    deleteAbsence.mutate(absence.id, {
      onSuccess: () => toast.success(ui.absences.toastWithdrawn),
    });
  };

  const handleMarkAllRead = () => {
    const prevUnread = initialUnreadIds;
    setInitialUnreadIds(new Set());
    markSeen.mutate(
      { all: true },
      {
        onError: () => setInitialUnreadIds(prevUnread),
      },
    );
  };

  return {
    counters,
    canApprove,
    tab,
    range,
    setRange,
    status,
    setStatus,
    search,
    setSearch,
    departmentId,
    setDepartmentId,
    type,
    setType,
    rejectDraft,
    setRejectDraft,
    sickApproveDraft,
    setSickApproveDraft,
    highlightedId,
    initialUnreadIds,
    items,
    requestsQuery,
    hasVisibleDraft,
    hasFilters,
    isPending: approve.isPending || reject.isPending || deleteAbsence.isPending,
    isMarkingSeen: markSeen.isPending,
    activeUnread: tab === 'inbox' ? counters?.inbox : counters?.mine,
    showMarkAllRead: tab === 'mine' && hasAnyUnread(counters?.mine),
    registerRow,
    handleTabChange,
    handleStartApprove,
    handleConfirmSickApprove,
    handleSubmitReject,
    handleWithdraw,
    handleMarkAllRead,
  };
}
