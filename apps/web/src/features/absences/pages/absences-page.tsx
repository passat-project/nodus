import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  canCreateConfirmedAbsence,
  canManageAbsencesOf,
  ui,
  type Absence,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import { useAbsenceCounters } from '../../../shared/api/absence-counters.js';
import { localIsoDay } from '../../../shared/lib/local-day.js';
import { useAbsenceToday } from '../../../shared/absences/absence-status-store.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { isOptimisticAbsenceId, useUpdateAbsence } from '../api/absences-api.js';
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
import type { DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { buildDragCommit } from '../lib/absence-drag-commit.js';
import {
  buildTimeline,
  periodLabel,
  shiftPeriod,
} from '../../../shared/ui/timeline/timeline-scale.js';
import { useAbsenceBoard } from '../lib/use-absence-board.js';
import { useAbsenceRequestsRoute } from '../lib/use-absence-requests-route.js';
import {
  useTimelineGestures,
  type GesturePeriod,
} from '../../../shared/ui/timeline/use-timeline-gestures.js';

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
    (patch: Partial<AbsenceViewState>) => {
      const next = { ...view, ...patch };
      void navigate({
        to: '/company',
        replace: true,
        search: (prev) => absenceViewSearch(prev, next, today),
      });
    },
    [navigate, today, view],
  );

  const timeline = useMemo(() => buildTimeline(view.scale, view.anchor), [view.scale, view.anchor]);
  const board = useAbsenceBoard(view, timeline, today);
  const { scope, absenceById } = board;
  const { data: counters } = useAbsenceCounters();
  const updateAbsence = useUpdateAbsence();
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
  });
  /** Правка периода/времени ждёт подтверждения: полосу легко задеть, а запись чужая. */
  const [pending, setPending] = useState<{
    absence: Absence;
    next: GesturePeriod;
    patch: UpdateAbsenceBody;
  } | null>(null);
  /** Подтверждённая правка в полёте до применения оптимистичного кэша (убирает скачок назад). */
  const [committing, setCommitting] = useState<
    | (GesturePeriod & {
        userId: string;
        absenceId: string;
      })
    | null
  >(null);

  const commitDrag = useCallback(
    (absenceId: string, edge: DragEdge, delta: number, unit: 'day' | 'slot' = 'day') => {
      const absence = absenceById.get(absenceId);
      if (!absence || !absence.canEdit || isOptimisticAbsenceId(absenceId)) return null;
      const committed = buildDragCommit(absence, edge, delta, unit);
      if (!committed) return null;
      // Молча не пишем: сначала «было → станет» и подтверждение. Полоса при
      // этом остаётся на новом месте (предпросмотр), чтобы видно было, что
      // именно подтверждается.
      setPending({ absence, ...committed });
      return committed.next;
    },
    [absenceById],
  );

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

  // Пока висит подтверждение правки, предпросмотр полосы не сбрасывается.
  const pendingRef = useRef(false);
  useEffect(() => {
    pendingRef.current = pending !== null;
  }, [pending]);
  const gestures = useTimelineGestures({
    timeline,
    trackAttr: 'data-absence-track',
    onBarCommit: commitDrag,
    onCreate: openCreate,
    holdPreview: () => pendingRef.current,
  });
  const { settle, consumeClick, startBarDrag, startCreate } = gestures;
  // Записи окна обновились (оптимистичный кэш или ответ сервера) — снимаем
  // предпросмотр, только если окно подтверждения не открыто. Не включаем `pending`
  // в зависимости, чтобы закрытие диалога не снимало `committing` раньше `onMutate`.
  useEffect(() => {
    if (!pendingRef.current) {
      settle();
      setCommitting(null);
    }
  }, [board.absences, settle]);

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

  const preview = useMemo(
    () =>
      pending
        ? {
            userId: pending.absence.userId,
            absenceId: pending.absence.id,
            ...pending.next,
          }
        : committing,
    [pending, committing],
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
          onCancel={() => {
            pendingRef.current = false;
            setPending(null);
            settle();
          }}
          onConfirm={() => {
            const current = pending;
            pendingRef.current = false;
            setCommitting({
              userId: current.absence.userId,
              absenceId: current.absence.id,
              ...current.next,
            });
            updateAbsence.mutate(
              { id: current.absence.id, patch: current.patch },
              { onSettled: () => setCommitting(null) },
            );
            setPending(null);
          }}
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
