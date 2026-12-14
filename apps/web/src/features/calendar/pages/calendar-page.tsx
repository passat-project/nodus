import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ui, type Resource } from '@nodus/contracts';
import { toast } from 'sonner';

import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { ApiError } from '../../../shared/api-client.js';
import { useCalendarCounters } from '../../../shared/api/calendar-counters.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useUpdateResourceBooking } from '../../../shared/calendar/calendar-api.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { WORK_END_TIME, WORK_START_TIME } from '../../../shared/ui/timeline/timeline-hours.js';
import { periodLabel } from '../../../shared/ui/timeline/timeline-scale.js';
import { useTimelineGestures } from '../../../shared/ui/timeline/use-timeline-gestures.js';
import { useResourceWindow } from '../api/use-resource-window.js';
import { CalendarLoadStatus } from '../components/calendar-load-status.js';
import { CalendarTabs } from '../components/calendar-tabs.js';
import { BookingChangeDialog } from '../components/dialogs/booking-change-dialog.js';
import {
  BookingFormDialog,
  type BookingDialogPrefill,
} from '../components/dialogs/booking-form-dialog.js';
import { ResourcePassportDialog } from '../components/dialogs/resource-passport-dialog.js';
import { ResourceRequestsDialog } from '../components/dialogs/resource-requests-dialog.js';
import type { BookingPreviewState } from '../components/gantt/resources-gantt-row.js';
import { ResourcesGantt } from '../components/gantt/resources-gantt.js';
import { ResourcesLegend } from '../components/gantt/resources-legend.js';
import { ResourcesListView } from '../components/gantt/resources-list-view.js';
import { ResourcesToolbar } from '../components/gantt/resources-toolbar.js';
import { buildBookingDragProposal, type BookingDragProposal } from '../lib/booking-drag.js';
import {
  buildResourceTimelineGroups,
  isoToMinskParts,
  minskDateTimeToIso,
} from '../lib/booking-timeline.js';
import {
  parseResourcesView,
  resourcesViewSearch,
  type ResourcesViewState,
} from '../lib/calendar-view-state.js';
import { MeetingsPage } from './meetings-page.js';

/**
 * Страница раздела «Календарь» (#470, §4c):
 * - `?tab=access` → `<ModuleAccessMatrix module="calendar" />` (ADR-0034);
 * - `?tab=resources` → диаграмма Ганта (список на телефоне);
 * - по умолчанию → неделя встреч.
 */
export function CalendarPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const panel = (id: string) => {
    if (id === 'access') return <ModuleAccessMatrix module="calendar" />;
    if (id === 'resources') return <ResourcesScheduleView search={search} />;
    return <MeetingsPage search={search} />;
  };
  return <CalendarTabs tab={search.tab} renderPanel={panel} />;
}

/** Рабочее пространство вкладки «Календарь → Ресурсы». */
function ResourcesScheduleView({ search }: { search: Record<string, unknown> }) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const me = useAuthStore((s) => s.user);
  const today = isoToMinskParts(new Date().toISOString()).date;

  const defaultScale = isMobile ? 'list' : 'day';
  const target = useMemo(
    () => parseResourcesView(search, today, defaultScale),
    [search, today, defaultScale],
  );
  const setView = useCallback(
    (patch: Partial<ResourcesViewState>) => {
      const next = { ...target, ...patch };
      void navigate({
        to: '/calendar',
        replace: true,
        search: (prev) => resourcesViewSearch(prev, next, today, defaultScale),
      });
    },
    [navigate, today, target, defaultScale],
  );

  const schedule = useResourceWindow(target, me?.id);
  const { view, timeline, types, resources, bookings } = schedule;
  const updateBooking = useUpdateResourceBooking();

  const canManageAny = types.some((item) => item.viewer.canManageResources);
  const canBookAny = types.some((item) => item.viewer.canBook);
  const showDriverPreset = resources.some((r) => r.ownerUserId === me?.id);
  const { data: counters } = useCalendarCounters();
  const canReviewRequests = counters?.canReviewRequests === true;

  const groups = useMemo(
    () =>
      buildResourceTimelineGroups({
        types,
        resources,
        bookings,
        timeline,
        today,
        selectedTypeId: view.typeId,
      }),
    [types, resources, bookings, timeline, today, view.typeId],
  );

  const [passportOpen, setPassportOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<Resource | null>(null);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingPrefill, setBookingPrefill] = useState<BookingDialogPrefill | null>(null);
  const [requestsOpen, setRequestsOpen] = useState(false);

  /** Ожидающее подтверждения изменение времени брони после drag/resize (1:1 с `AbsencesPage`). */
  const [pendingDrag, setPendingDrag] = useState<BookingDragProposal | null>(null);
  /** Подтверждённый перенос в полёте — держит полосу на новом месте до ответа сервера. */
  const [committingDrag, setCommittingDrag] = useState<BookingPreviewState | null>(null);
  const pendingDragRef = useRef(false);
  useEffect(() => {
    pendingDragRef.current = pendingDrag !== null;
  }, [pendingDrag]);

  /** Протяжка по пустой дорожке ресурса открывает диалог бронирования с предзаполнением. */
  const handleCreateRange = useCallback(
    (
      resourceId: string,
      startDate: string,
      endDate: string,
      time?: { startTime: string; endTime: string },
    ) => {
      const startsAt = minskDateTimeToIso(startDate, time?.startTime ?? WORK_START_TIME);
      const endsAt = minskDateTimeToIso(endDate, time?.endTime ?? WORK_END_TIME);
      setBookingPrefill({ resourceId, startsAt, endsAt });
      setBookingOpen(true);
    },
    [],
  );

  /** Перетаскивание/растяжение полосы брони — НЕ сохраняет молча, а открывает подтверждение. */
  const handleBarDragCommit = useCallback(
    (bookingId: string, edge: DragEdge, delta: number, unit: 'day' | 'slot') => {
      const found = bookings.find((b) => b.id === bookingId);
      if (!found) return null;
      const proposal = buildBookingDragProposal(found, edge, delta, unit);
      if (!proposal) return null;
      setPendingDrag(proposal);
      return proposal.next;
    },
    [bookings],
  );

  const gestures = useTimelineGestures({
    timeline,
    trackAttr: 'data-resource-track',
    onBarCommit: handleBarDragCommit,
    onCreate: handleCreateRange,
    holdPreview: () => pendingDragRef.current,
  });
  const { settle: settleGestures, consumeClick } = gestures;

  // После обновления списка броней снимаем предпросмотр, если окно подтверждения не открыто.
  useEffect(() => {
    if (!pendingDragRef.current) {
      settleGestures();
      setCommittingDrag(null);
    }
  }, [bookings, settleGestures]);

  const preview = useMemo<BookingPreviewState | null>(
    () =>
      pendingDrag
        ? {
            resourceId: pendingDrag.booking.resourceId,
            bookingId: pendingDrag.booking.id,
            ...pendingDrag.next,
          }
        : committingDrag,
    [pendingDrag, committingDrag],
  );

  const periodText = periodLabel(timeline.scale, view.anchor);
  const shift = (dir: -1 | 1) => setView({ anchor: schedule.shift(dir) });

  return (
    <div className="relative flex h-full min-h-0 flex-col" data-calendar-resources-page>
      <ResourcesToolbar
        types={types}
        selectedTypeId={view.typeId}
        preset={view.preset}
        scale={view.scale}
        canManageAny={canManageAny}
        canBookAny={canBookAny}
        showDriverPreset={showDriverPreset}
        canReviewRequests={canReviewRequests}
        requestsUnread={counters?.requests}
        onOpenRequests={() => setRequestsOpen(true)}
        onSelectType={(typeId) => {
          const picked = types.find((item) => item.id === typeId);
          setView({
            typeId,
            ...(picked && view.scale !== 'list' ? { scale: picked.defaultScale } : {}),
          });
        }}
        onPreset={(preset) => setView({ preset })}
        onToday={() => setView({ anchor: today })}
        onScale={(scale) => setView({ scale })}
        onAddResource={() => {
          setEditingResource(null);
          setPassportOpen(true);
        }}
        onCreateBooking={() => {
          setBookingPrefill(view.typeId ? { typeId: view.typeId } : null);
          setBookingOpen(true);
        }}
      />

      <CalendarLoadStatus slow={schedule.slow} failed={schedule.failed} retry={schedule.retry} />
      {schedule.cold || (schedule.failed && !schedule.holding) ? null : view.scale === 'list' ? (
        <ResourcesListView
          bookings={bookings}
          anchor={view.anchor}
          periodText={periodText}
          onPickDate={(anchor) => setView({ anchor })}
          onShiftPeriod={shift}
          pending={schedule.holding}
          onOpenBooking={(id) => openCardViaBridge({ kind: 'booking', id })}
        />
      ) : (
        <>
          <ResourcesGantt
            groups={groups}
            timeline={timeline}
            today={today}
            anchor={view.anchor}
            periodText={periodText}
            gesture={gestures.gesture}
            preview={preview}
            pending={schedule.holding}
            onPickDate={(anchor) => setView({ anchor })}
            onShiftPeriod={shift}
            onOpenBooking={(id) => {
              if (!consumeClick()) openCardViaBridge({ kind: 'booking', id });
            }}
            onEditResource={(res) => {
              setEditingResource(res);
              setPassportOpen(true);
            }}
            onCreateStart={gestures.startCreate}
            onBarDragStart={gestures.startBarDrag}
          />
          <ResourcesLegend hint={canBookAny ? ui.calendar.resources.hintCreate : undefined} />
        </>
      )}

      {pendingDrag ? (
        <BookingChangeDialog
          booking={pendingDrag.booking}
          nextStartsAt={pendingDrag.startsAt}
          nextEndsAt={pendingDrag.endsAt}
          onCancel={() => {
            pendingDragRef.current = false;
            setPendingDrag(null);
            settleGestures();
          }}
          onConfirm={() => {
            const current = pendingDrag;
            pendingDragRef.current = false;
            setCommittingDrag({
              resourceId: current.booking.resourceId,
              bookingId: current.booking.id,
              ...current.next,
            });
            updateBooking.mutate(
              {
                id: current.booking.id,
                patch: { startsAt: current.startsAt, endsAt: current.endsAt },
              },
              {
                onError: (err) => {
                  setCommittingDrag(null);
                  settleGestures();
                  toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
                },
                onSettled: () => setCommittingDrag(null),
              },
            );
            setPendingDrag(null);
          }}
        />
      ) : null}

      <ResourcePassportDialog
        open={passportOpen}
        resource={editingResource}
        types={types}
        defaultTypeId={view.typeId}
        onClose={() => setPassportOpen(false)}
      />

      <BookingFormDialog
        open={bookingOpen}
        booking={null}
        prefill={bookingPrefill}
        types={types}
        resources={resources}
        onClose={() => setBookingOpen(false)}
      />

      <ResourceRequestsDialog open={requestsOpen} onClose={() => setRequestsOpen(false)} />
    </div>
  );
}
