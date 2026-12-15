import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ui,
  type Absence,
  type AbsenceRequestItem,
  type AbsenceRequestsRange,
  type AbsenceRequestsStatusFilter,
  type AbsenceRequestsTab,
  type AbsenceType,
  type VacationAdjust,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { useAbsenceCounters } from '../../../shared/api/absence-counters.js';
import { hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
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
  const canApprove = counters?.canApprove ?? false;

  const resolveDefaultTab = useCallback(
    (requested?: AbsenceRequestsTab): AbsenceRequestsTab => {
      if (requested === 'inbox' && canApprove) return 'inbox';
      if (requested === 'mine') return 'mine';
      return canApprove ? 'inbox' : 'mine';
    },
    [canApprove],
  );

  const [tab, setTab] = useState<AbsenceRequestsTab>(() => resolveDefaultTab(initialTab));
  const [range, setRange] = useState<AbsenceRequestsRange>('all');
  const [status, setStatus] = useState<AbsenceRequestsStatusFilter>(() =>
    initialRequestId ? 'all' : resolveDefaultTab(initialTab) === 'inbox' ? 'planned' : 'all',
  );
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [type, setType] = useState<AbsenceType | null>(null);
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
    setStatus(initialRequestId ? 'all' : nextTab === 'inbox' ? 'planned' : 'all');
    setSearch('');
    setDepartmentId(null);
    setType(null);
  }, [open, initialTab, initialRequestId, resolveDefaultTab]);

  const queryParams = useMemo(
    () => ({
      tab,
      range,
      status,
      ...(tab === 'inbox' && departmentId ? { departmentId } : {}),
      ...(tab === 'inbox' && type ? { type } : {}),
      ...(tab === 'inbox' && search.trim() ? { search: search.trim() } : {}),
    }),
    [tab, range, status, departmentId, type, search],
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
    if (!open || !initialRequestId || scrolledRequestRef.current === initialRequestId) return;
    if (!items.some((item) => item.absence.id === initialRequestId)) return;
    scrolledRequestRef.current = initialRequestId;
    setHighlightedId(initialRequestId);
    const node = scrollRoot?.querySelector<HTMLElement>(
      `[data-absence-request-row="${initialRequestId}"]`,
    );
    node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const timer = setTimeout(() => setHighlightedId(null), HIGHLIGHT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [open, initialRequestId, items, scrollRoot]);

  const unreadMineIds = useMemo(() => {
    const ids = new Set<string>();
    if (tab !== 'mine') return ids;
    for (const item of items) {
      if (item.unread) ids.add(item.absence.id);
    }
    return ids;
  }, [tab, items]);

  const handleMarkSeenBatch = useCallback(
    (ids: string[]) => {
      if (ids.length > 0) markSeen.mutate({ ids });
    },
    [markSeen],
  );

  const { registerRow } = useAbsenceRequestsSeen({
    enabled: open && tab === 'mine',
    scrollRoot,
    unreadIds: unreadMineIds,
    onMarkSeen: handleMarkSeenBatch,
  });

  const hasVisibleDraft =
    (rejectDraft !== null && items.some((item) => item.absence.id === rejectDraft.id)) ||
    (sickApproveDraft !== null && items.some((item) => item.absence.id === sickApproveDraft.id));

  const hasFilters =
    range !== 'all' ||
    (tab === 'inbox' ? status !== 'planned' : status !== 'all') ||
    (tab === 'inbox' && (Boolean(search.trim()) || departmentId !== null || type !== null));

  const handleTabChange = (nextTab: AbsenceRequestsTab) => {
    setTab(nextTab);
    setRange('all');
    setStatus(nextTab === 'inbox' ? 'planned' : 'all');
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
    setInitialUnreadIds(new Set());
    markSeen.mutate({ all: true });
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
