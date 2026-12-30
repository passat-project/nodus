import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { canCreateConfirmedAbsence, canManageAbsencesOf, ui } from '@nodus/contracts';

import { useAbsenceCounters } from '../../../shared/api/absence-counters.js';
import { useWorkCalendarRange } from '../../../shared/calendar/calendar-api.js';
import { localIsoDay } from '../../../shared/lib/local-day.js';
import { useAbsenceToday } from '../../../shared/absences/absence-status-store.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { isOptimisticAbsenceId } from '../api/absences-api.js';
import { AbsenceChangeDialog } from '../components/absence-change-dialog.js';
import { AbsenceDialog, type AbsenceDialogMode } from '../components/absence-dialog.js';
import { AbsenceRequestsDialog } from '../components/absence-requests-dialog.js';
import { AbsenceSettingsDialog } from '../components/absence-settings-dialog.js';
import { AbsencesHistoryDialog } from '../components/absences-history-dialog.js';
import { AbsencesLegend } from '../components/absences-legend.js';
import { AbsencesTimeline } from '../components/absences-timeline.js';
import { AbsencesToolbar } from '../components/absences-toolbar.js';
import { MobileAbsencesView } from '../components/mobile-absences-view.js';
import type { TimelineRowHandlers } from '../components/timeline-row.js';
import {
  absenceViewSearch,
  parseAbsenceView,
  type AbsenceViewState,
} from '../lib/absence-view-state.js';
import {
  buildTimeline,
  periodLabel,
  periodOf,
  shiftPeriod,
} from '../../../shared/ui/timeline/timeline-scale.js';
import { useAbsenceBoard } from '../lib/use-absence-board.js';
import { useAbsenceDragConfirm } from '../lib/use-absence-drag-confirm.js';
import { useAbsenceRequestsRoute } from '../lib/use-absence-requests-route.js';

/**
 * Вкладка «Отсутствия» раздела «Компания» (#1097, #1239): график — сотрудники
 * слева, даты сверху, полосы отсутствий с причиной. Вид (масштаб, период,
 * режим «График отпусков») живёт в адресе: ссылку можно переслать, F5 и
 * открытая карточка сотрудника вид не сбрасывают. Запись добавляют кнопкой
 * «Создать» или проведя по строке сотрудника; полосу двигают мышью и
 * стрелками — правка оптимистична.
 */
export function AbsencesPage() {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const today = useAbsenceToday();
  const view = useMemo(
    () => parseAbsenceView({ scale: search.scale, date: search.date, plan: search.plan }, today),
    [search.scale, search.date, search.plan, today],
  );
  const setView = useCallback(
    (patch: Partial<AbsenceViewState>, opts?: { clearRequests?: boolean }) => {
      const next = { ...view, ...patch };
      void navigate({
        to: '/company',
        replace: true,
        search: (prev) => {
          const updated = absenceViewSearch(prev, next, today);
          if (opts?.clearRequests) {
            delete updated.requests;
            delete updated.requestId;
          }
          return updated;
        },
      });
    },
    [navigate, today, view],
  );

  const periodBounds = useMemo(() => periodOf(view.scale, view.anchor), [view.scale, view.anchor]);
  const workCalendar = useWorkCalendarRange(periodBounds.from, periodBounds.to);
  const timeline = useMemo(
    () => buildTimeline(view.scale, view.anchor, workCalendar.map),
    [view.scale, view.anchor, workCalendar.map],
  );
  const board = useAbsenceBoard(view, timeline, today);
  const { scope, absenceById } = board;
  const { data: counters } = useAbsenceCounters();
  const [dialog, setDialog] = useState<AbsenceDialogMode | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const {
    requestsDialog,
    openRequestsDialog,
    closeRequestsDialog,
    settingsOpen,
    setSettingsOpen,
    handleGoToTimeline,
    handleResubmit,
  } = useAbsenceRequestsRoute({
    search,
    toolbar: board.toolbar,
    groups: board.groups,
    setView,
    setDialog,
    isMobile,
  });

  const openCreate = useCallback(
    (
      userId: string | null,
      startDate?: string,
      endDate?: string,
      time?: { startTime: string; endTime: string },
    ) => {
      const canConfirm = userId ? canCreateConfirmedAbsence(scope, userId) : scope.all;
      setDialog({
        kind: 'create',
        prefill: {
          userId,
          startDate,
          endDate,
          startTime: time?.startTime,
          endTime: time?.endTime,
          status: view.plan || !canConfirm ? 'planned' : 'confirmed',
        },
      });
    },
    [scope, view.plan],
  );

  const { gestures, pending, preview, commitDrag, cancelPending, confirmPending } =
    useAbsenceDragConfirm({
      timeline,
      absences: board.absences,
      absenceById,
      onCreate: openCreate,
    });
  const { consumeClick, startBarDrag, startCreate } = gestures;

  const handlers = useMemo<TimelineRowHandlers>(
    () => ({
      onOpenAbsence: (absenceId) => {
        if (consumeClick() || isOptimisticAbsenceId(absenceId)) return;
        const absence = absenceById.get(absenceId);
        if (absence) setDialog({ kind: 'edit', absence });
      },
      onOpenEmployee: (userId, rect) => openCardViaBridge({ kind: 'employee', id: userId }, rect),
      onBarDragStart: startBarDrag,
      onBarNudge: (absenceId, edge, delta) => void commitDrag(absenceId, edge, delta),
      onCreateStart: startCreate,
    }),
    [absenceById, commitDrag, consumeClick, startBarDrag, startCreate],
  );

  const inactiveIds = useMemo(
    () => new Set(board.users.filter((u) => u.status !== 'active').map((u) => u.id)),
    [board.users],
  );
  const canAddFor = useCallback(
    (userId: string) =>
      !inactiveIds.has(userId) && (userId === scope.actorId || canManageAbsencesOf(scope, userId)),
    [inactiveIds, scope],
  );

  const hasAddableRow = useMemo(
    () => board.groups.some((group) => group.rows.some((row) => canAddFor(row.user.id))),
    [board.groups, canAddFor],
  );
  const hasActiveFilters =
    board.toolbar.query.trim().length > 0 ||
    board.toolbar.hasComplexTree ||
    Boolean(board.toolbar.activeViewId) ||
    Object.values(board.toolbar.filters).some((value) => value !== undefined && value !== '');

  return (
    <div data-absences-page className="relative flex h-full min-h-0 flex-col">
      {isMobile ? (
        <MobileAbsencesView
          groups={board.groups}
          today={today}
          anchor={view.anchor}
          periodLabel={periodLabel(view.scale, view.anchor)}
          query={board.toolbar.query}
          onQueryChange={board.toolbar.setQuery}
          onShiftPeriod={(direction) =>
            setView({ anchor: shiftPeriod(view.scale, view.anchor, direction) })
          }
          onToday={() => setView({ anchor: today })}
          onPickDate={(date) => setView({ anchor: localIsoDay(date) ?? today })}
          onCreate={() => openCreate(scope.all ? null : scope.actorId)}
          onOpenAbsence={(absenceId) => {
            const absence = absenceById.get(absenceId);
            if (absence) setDialog({ kind: 'edit', absence });
          }}
          onOpenEmployee={(userId) => openCardViaBridge({ kind: 'employee', id: userId })}
          onOpenRequests={openRequestsDialog}
          requestsUnread={counters?.buckets}
          isLoading={board.isLoading}
        />
      ) : (
        <>
          <AbsencesToolbar
            toolbar={board.toolbar}
            filterDefs={board.filterDefs}
            departments={board.departments}
            departmentId={
              typeof board.toolbar.filters.department === 'string'
                ? board.toolbar.filters.department
                : null
            }
            onDepartment={(departmentId) =>
              board.toolbar.setFilter('department', departmentId ?? undefined)
            }
            scale={view.scale}
            vacationPlan={view.plan}
            // Кадры выбирают сотрудника в окне; остальным подставляется он сам.
            onCreate={() => openCreate(scope.all ? null : scope.actorId)}
            onToday={() => setView({ anchor: today })}
            onScale={(scale) => setView({ scale })}
            requestsOpen={requestsDialog.open}
            onOpenRequests={openRequestsDialog}
            historyOpen={historyOpen}
            onToggleHistory={() => setHistoryOpen((open) => !open)}
            canManageSettings={Boolean(scope.all || scope.canApprove)}
            onOpenSettings={() => setSettingsOpen(true)}
            onVacationPlan={(plan) => {
              // План отпусков — отдельный взгляд: оставленный фильтр причины
              // («Больничные») показал бы пустой график без объяснения.
              if (plan) board.toolbar.setFilter('absenceType', undefined);
              setView({ plan, scale: plan ? 'year' : 'month' });
            }}
          />
          <AbsencesTimeline
            groups={board.groups}
            timeline={timeline}
            today={today}
            periodLabel={periodLabel(view.scale, view.anchor)}
            anchor={view.anchor}
            onPickDate={(anchor) => setView({ anchor })}
            onShiftPeriod={(direction) =>
              setView({ anchor: shiftPeriod(view.scale, view.anchor, direction) })
            }
            canAddFor={canAddFor}
            vacationByUser={board.vacationByUser}
            gesture={gestures.gesture}
            preview={preview}
            handlers={handlers}
            isLoading={board.isLoading}
            isFetching={board.isFetching}
            isError={board.isError}
            onRetry={board.refetch}
            hasActiveFilters={hasActiveFilters}
            onResetFilters={() => {
              board.toolbar.resetAll();
              board.toolbar.setQuery('');
            }}
          />
          <AbsencesLegend
            shownTypes={board.shownTypes}
            hint={hasAddableRow ? ui.absences.hintCreate : undefined}
          />
        </>
      )}
      <AbsenceRequestsDialog
        open={requestsDialog.open}
        initialTab={requestsDialog.tab}
        initialRequestId={requestsDialog.requestId}
        today={today}
        departments={board.departments}
        onClose={closeRequestsDialog}
        onOpenAbsence={(absence) => setDialog({ kind: 'edit', absence })}
        onGoToTimeline={handleGoToTimeline}
        onResubmit={handleResubmit}
      />
      <AbsenceSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <AbsencesHistoryDialog
        open={historyOpen}
        users={board.users}
        scope={scope}
        today={today}
        onClose={() => setHistoryOpen(false)}
      />
      {pending ? (
        <AbsenceChangeDialog
          absence={pending.absence}
          employeeName={
            board.users.find((user) => user.id === pending.absence.userId)?.displayName ?? ''
          }
          next={pending.next}
          today={today}
          onCancel={cancelPending}
          onConfirm={confirmPending}
        />
      ) : null}
      {dialog ? (
        <AbsenceDialog
          mode={dialog}
          users={board.users}
          scope={scope}
          today={today}
          onClose={() => setDialog(null)}
          onResubmit={handleResubmit}
        />
      ) : null}
    </div>
  );
}
