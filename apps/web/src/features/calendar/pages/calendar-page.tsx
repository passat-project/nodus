import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ui, type Resource } from '@nodus/contracts';
import { toast } from 'sonner';

import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import {
  useResourceBookings,
  useResources,
  useResourceTypes,
  useUpdateResourceBooking,
} from '../../../shared/calendar/calendar-api.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { localIsoDay } from '../../../shared/lib/local-day.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { applyDrag, type DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import { applyTimeDrag } from '../../../shared/ui/timeline/timeline-hours.js';
import {
  buildTimeline,
  periodLabel,
  shiftPeriod,
  type TimelineScale,
} from '../../../shared/ui/timeline/timeline-scale.js';
import type { GesturePeriod } from '../../../shared/ui/timeline/use-timeline-gestures.js';
import {
  BookingFormDialog,
  type BookingDialogPrefill,
} from '../components/dialogs/booking-form-dialog.js';
import { ResourcePassportDialog } from '../components/dialogs/resource-passport-dialog.js';
import { ResourcesGantt } from '../components/gantt/resources-gantt.js';
import { ResourcesLegend } from '../components/gantt/resources-legend.js';
import { ResourcesListView } from '../components/gantt/resources-list-view.js';
import { ResourcesToolbar } from '../components/gantt/resources-toolbar.js';
import {
  bookingEndDateMinsk,
  buildResourceTimelineGroups,
  isSingleMinskDayBooking,
  isoToMinskParts,
  minskDateTimeToIso,
} from '../lib/booking-timeline.js';
import {
  parseResourcesView,
  resourcesViewSearch,
  type ResourcesViewState,
} from '../lib/calendar-view-state.js';

/**
 * Страница раздела «Календарь» (#470, §4c):
 * - `?tab=access` → `<ModuleAccessMatrix module="calendar" />` (ADR-0034);
 * - по умолчанию (`?tab=resources`) → диаграмма Ганта ресурсов компании;
 * - на мобильном PWA по умолчанию открывается вид «Список» (удобно водителю в «Моих поездках»).
 */
export function CalendarPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  if (search.tab === 'access') return <ModuleAccessMatrix module="calendar" />;
  return <ResourcesScheduleView search={search} />;
}

/** Рабочее пространство вкладки «Календарь → Ресурсы». */
function ResourcesScheduleView({ search }: { search: Record<string, unknown> }) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const me = useAuthStore((s) => s.user);
  const today = localIsoDay(new Date()) ?? new Date().toISOString().slice(0, 10);

  const defaultScale = isMobile ? 'list' : 'day';
  const view = useMemo(
    () => parseResourcesView(search, today, defaultScale),
    [search, today, defaultScale],
  );
  const setView = useCallback(
    (patch: Partial<ResourcesViewState>) => {
      const next = { ...view, ...patch };
      void navigate({
        to: '/calendar',
        replace: true,
        search: (prev) => resourcesViewSearch(prev, next, today, defaultScale),
      });
    },
    [navigate, today, view, defaultScale],
  );

  const timelineScale: TimelineScale = view.scale === 'list' ? 'week' : view.scale;
  const timeline = useMemo(
    () => buildTimeline(timelineScale, view.anchor),
    [timelineScale, view.anchor],
  );
  const windowFrom = useMemo(() => minskDateTimeToIso(timeline.from, '00:00'), [timeline.from]);
  const windowTo = useMemo(() => {
    const endMs = Date.parse(minskDateTimeToIso(timeline.to, '23:59')) + 60_000;
    return new Date(endMs).toISOString();
  }, [timeline.to]);

  const typesQuery = useResourceTypes();
  const resourcesQuery = useResources();
  const bookingsQuery = useResourceBookings({
    from: windowFrom,
    to: windowTo,
    ...(view.typeId ? { typeId: view.typeId } : {}),
    ...(view.preset === 'my_bookings' && me?.id ? { holderUserId: me.id } : {}),
    ...(view.preset === 'my_trips' && me?.id ? { ownerUserId: me.id } : {}),
  });
  const updateBooking = useUpdateResourceBooking();

  const types = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const resources = useMemo(() => resourcesQuery.data ?? [], [resourcesQuery.data]);
  const bookings = useMemo(() => bookingsQuery.data ?? [], [bookingsQuery.data]);

  const canManageAny = types.some((item) => item.viewer.canManageResources);
  const canBookAny = types.some((item) => item.viewer.canBook);
  const showDriverPreset = resources.some((r) => r.ownerUserId === me?.id);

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

  /** Обработка протяжки по пустой дорожке ресурса: открывает диалог бронирования с предзаполнением. */
  const handleCreateRange = useCallback(
    (
      resourceId: string,
      startDate: string,
      endDate: string,
      time?: { startTime: string; endTime: string },
    ) => {
      const startsAt = minskDateTimeToIso(startDate, time?.startTime ?? '09:00');
      const endsAt = minskDateTimeToIso(endDate, time?.endTime ?? '18:00');
      setBookingPrefill({ resourceId, startsAt, endsAt });
      setBookingOpen(true);
    },
    [],
  );

  /** Обработка перетаскивания полосы бронирования на Ганте. */
  const handleBarDragCommit = useCallback(
    (
      bookingId: string,
      edge: DragEdge,
      delta: number,
      unit: 'day' | 'slot',
    ): GesturePeriod | null => {
      const found = bookings.find((b) => b.id === bookingId);
      if (!found || !found.endsAt || !found.permissions.canEdit) return null;
      const startParts = isoToMinskParts(found.startsAt);
      const endParts = isoToMinskParts(found.endsAt);
      let nextStartsIso: string;
      let nextEndsIso: string;
      let nextPeriod: GesturePeriod;

      if (unit === 'slot') {
        // Многодневную (или пересекающую полночь 00:00) бронь нельзя перетаскивать по часовой шкале одного дня.
        if (!isSingleMinskDayBooking(found.startsAt, found.endsAt)) return null;
        const nextTime = applyTimeDrag(
          { startTime: startParts.time, endTime: endParts.time },
          edge,
          delta,
        );
        nextStartsIso = minskDateTimeToIso(startParts.date, nextTime.startTime);
        nextEndsIso = minskDateTimeToIso(startParts.date, nextTime.endTime);
        nextPeriod = {
          startDate: startParts.date,
          endDate: startParts.date,
          startTime: nextTime.startTime,
          endTime: nextTime.endTime,
        };
      } else {
        const currentVisualEnd =
          bookingEndDateMinsk(startParts.date, found.endsAt) ?? endParts.date;
        const nextDates = applyDrag(
          { startDate: startParts.date, endDate: currentVisualEnd },
          edge,
          delta,
        );
        const endDateShiftDays = Math.round(
          (Date.parse(`${nextDates.endDate ?? nextDates.startDate}T00:00:00Z`) -
            Date.parse(`${currentVisualEnd}T00:00:00Z`)) /
            86_400_000,
        );
        const shiftedEndMs = Date.parse(found.endsAt) + endDateShiftDays * 86_400_000;
        nextStartsIso = minskDateTimeToIso(nextDates.startDate, startParts.time);
        nextEndsIso = new Date(shiftedEndMs).toISOString();
        nextPeriod = {
          startDate: nextDates.startDate,
          endDate: bookingEndDateMinsk(nextDates.startDate, nextEndsIso) ?? nextDates.startDate,
        };
      }

      if (
        Date.parse(nextEndsIso) <= Date.parse(nextStartsIso) ||
        (nextStartsIso === found.startsAt && nextEndsIso === found.endsAt)
      ) {
        return null;
      }

      updateBooking.mutate(
        { id: bookingId, patch: { startsAt: nextStartsIso, endsAt: nextEndsIso } },
        {
          onError: (err) =>
            toast.error(err instanceof ApiError ? err.message : ui.common.saveError),
        },
      );
      return nextPeriod;
    },
    [bookings, updateBooking],
  );

  const periodText = periodLabel(timelineScale, view.anchor);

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

      {view.scale === 'list' ? (
        <ResourcesListView
          bookings={bookings}
          anchor={view.anchor}
          periodText={periodText}
          onPickDate={(anchor) => setView({ anchor })}
          onShiftPeriod={(dir) => setView({ anchor: shiftPeriod(timelineScale, view.anchor, dir) })}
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
            isLoading={typesQuery.isLoading || resourcesQuery.isLoading}
            isFetching={bookingsQuery.isPlaceholderData}
            onPickDate={(anchor) => setView({ anchor })}
            onShiftPeriod={(dir) =>
              setView({ anchor: shiftPeriod(timelineScale, view.anchor, dir) })
            }
            onOpenBooking={(id) => openCardViaBridge({ kind: 'booking', id })}
            onEditResource={(res) => {
              setEditingResource(res);
              setPassportOpen(true);
            }}
            onCreateRange={handleCreateRange}
            onBarDragCommit={handleBarDragCommit}
          />
          <ResourcesLegend hint={canBookAny ? ui.calendar.resources.hintCreate : undefined} />
        </>
      )}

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
    </div>
  );
}
