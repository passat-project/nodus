import { useState } from 'react';
import {
  MEETING_LIMITS,
  ui,
  type MeetingInterval,
  type ResourceBookingScope,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useResources, useResourceTypes } from '../../../../shared/calendar/calendar-api.js';
import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { useMeeting, useMeetingAvailability } from '../../api/meeting-queries.js';
import { availabilityRows } from '../../lib/availability-rows.js';
import { formatBookingBarPeriod } from '../../lib/booking-timeline.js';
import { availabilityRequest, meetingDraft } from '../../lib/meeting-draft.js';
import type { MeetingChange } from '../meetings/use-meeting-gesture.js';
import { AvailabilityPanel } from './availability-panel.js';
import { PeriodBoundaries } from './meeting-period-fields.js';
import { ScopeButton } from './scope-button.js';

/**
 * Подтверждение переноса встречи. Новое время можно поправить тут же: на шкале видно,
 * кто из участников и какие ресурсы заняты, а свободное окно ставится одним нажатием.
 * У повторяющейся встречи «Применить» спрашивает, что переносить: её одну или серию.
 */
export function MeetingChangeDialog({
  change: { item, interval: proposed },
  onClose,
}: {
  change: MeetingChange;
  onClose: () => void;
}) {
  const t = ui.calendar.meetings;
  const [interval, setInterval] = useState<MeetingInterval>(proposed);
  const save = useMeetingMutation();
  const detail = useMeeting(item.id, item.occurrenceStart, true);
  const meeting = detail.data && !detail.data.opaqueBusy ? detail.data : undefined;
  const { data: types = [] } = useResourceTypes();
  const { data: resources = [] } = useResources();
  const draft = meeting ? meetingDraft(interval, meeting) : null;
  const request = draft ? availabilityRequest(draft, meeting) : null;
  const availability = useMeetingAvailability(request);
  const startMs = Date.parse(interval.startsAt);
  const endMs = Date.parse(interval.endsAt);
  const invalid =
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs ||
    endMs - startMs > MEETING_LIMITS.maxDurationDays * 86_400_000;
  // За дату окончания серии можно перенести только одно выбранное вхождение.
  const pastUntil = !!meeting?.recurrence?.until && Date.parse(meeting.recurrence.until) < startMs;
  const scopes: ResourceBookingScope[] = pastUntil ? ['this'] : ['this', 'following', 'all'];
  const checked = availability.stale ? undefined : availability.data;
  const busy = checked?.resources.some((r) => !r.available || r.linked?.available === false);
  const issue = invalid ? t.invalidPeriod : busy ? t.resourceConflict : null;
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="max-w-2xl sm:max-w-2xl"
        showCloseButton={false}
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t.dragTitle}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium break-words">{item.title}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {ui.calendar.bookingCard.dragFrom}:{' '}
            {formatBookingBarPeriod(item.startsAt, item.endsAt).full}
          </p>
        </div>
        <PeriodBoundaries {...interval} allDay={item.allDay} onChange={setInterval} />
        {draft && meeting ? (
          <AvailabilityPanel
            draft={draft}
            rows={availabilityRows(
              draft,
              meeting.organizer.id,
              new Map(meeting.attendees.map(({ user }) => [user.id, user])),
              { types, resources },
              availability.data,
            )}
            data={availability.data}
            stale={availability.stale}
            failed={availability.failed}
            limited={!request && !invalid}
            retry={() => void availability.refetch()}
            onPick={setInterval}
          />
        ) : detail.isError ? null : (
          <div className="min-h-[9.6rem] rounded-lg bg-muted/50 dark:bg-muted" aria-busy />
        )}
        <DialogFooter className="sm:items-center">
          {issue ? (
            <p role="alert" className="order-last text-label text-danger sm:order-none sm:mr-auto">
              {issue}
            </p>
          ) : null}
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.cancel}
          </Button>
          <ScopeButton
            disabled={save.isPending || invalid || busy}
            repeating={item.repeating}
            question={t.seriesMove}
            scopes={scopes}
            onPick={(scope) =>
              save.mutate(
                {
                  kind: 'update',
                  id: item.id,
                  original: item,
                  body: { ...interval, occurrenceStart: item.occurrenceStart, scope },
                },
                { onSuccess: onClose },
              )
            }
          >
            {t.apply}
          </ScopeButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
