import { X } from 'lucide-react';
import { useState } from 'react';
import {
  ErrorCode,
  MEETING_LIMITS,
  createMeetingBodySchema,
  meetingUrlSchema,
  ui,
  type CreateMeetingBody,
  type Meeting,
  type MeetingInterval,
  type ResourceBookingScope,
  type UserRef,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useResources, useResourceTypes } from '../../../../shared/calendar/calendar-api.js';
import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { useMeetingAvailability } from '../../api/meeting-queries.js';
import {
  availabilityRequest,
  meetingDraft,
  missingResourceField,
  type PatchMeeting,
} from '../../lib/meeting-draft.js';
import { AvailabilityStrip } from './availability-strip.js';
import { MeetingGuests } from './meeting-guests.js';
import { MeetingOptions } from './meeting-options.js';
import { MeetingPeriodFields } from './meeting-period-fields.js';
import { MeetingReminders } from './meeting-reminders.js';
import { MeetingResources } from './meeting-resources.js';
import { ScopePicker } from './scope-picker.js';

const t = ui.calendar.meetings;

export function MeetingFormDialog({
  interval,
  initialGuest,
  meeting,
  onClose,
  onSaved,
}: {
  interval: MeetingInterval;
  initialGuest?: UserRef | null;
  meeting?: Meeting;
  onClose: () => void;
  onSaved?: (meeting: Meeting) => void;
}) {
  const me = useAuthStore((s) => s.user);
  const [draft, setDraft] = useState(() => meetingDraft(interval, meeting, initialGuest));
  const [scope, setScope] = useState<ResourceBookingScope>('this');
  const [conflict, setConflict] = useState(false);
  const [names, setNames] = useState(() => {
    const map = new Map<string, UserRef>();
    if (me) map.set(me.id, { id: me.id, displayName: me.displayName, avatarUrl: null });
    if (initialGuest) map.set(initialGuest.id, initialGuest);
    for (const { user } of meeting?.attendees ?? []) map.set(user.id, user);
    return map;
  });
  const save = useMeetingMutation();
  const { data: types = [] } = useResourceTypes();
  const { data: resources = [] } = useResources();
  const request = availabilityRequest(draft, meeting);
  const availability = useMeetingAvailability(request);
  const patch: PatchMeeting = (value) => {
    setConflict(false);
    setDraft((previous) => ({ ...previous, ...value }));
  };
  function toggle(id: string, user?: UserRef) {
    if (user) setNames((prev) => new Map(prev).set(id, user));
    patch({
      attendeeIds: draft.attendeeIds.includes(id)
        ? draft.attendeeIds.filter((item) => item !== id)
        : [...draft.attendeeIds, id],
    });
  }

  const single = !!meeting?.recurrence && scope === 'this';
  const invalidDate = draft.startsAt >= draft.endsAt;
  const invalidRepeat =
    !single && draft.recurrence?.until && draft.recurrence.until < draft.startsAt;
  const invalidUrl = draft.meetingUrl && !meetingUrlSchema.safeParse(draft.meetingUrl).success;
  const busy = availability.data?.resources.some(
    (r) => !r.available || r.linked?.available === false,
  );
  const issue = invalidDate
    ? t.invalidPeriod
    : invalidRepeat
      ? t.invalidRepeat
      : invalidUrl
        ? t.invalidUrl
        : null;
  const canSkip = !!draft.recurrence && !single && (busy || conflict);
  const disabled =
    !draft.title.trim() ||
    !!issue ||
    missingResourceField(draft, resources, types) ||
    save.isPending;

  function submit(conflictPolicy: 'skip' | 'fail') {
    const payload = createMeetingBodySchema.safeParse({ ...draft, conflictPolicy });
    if (!payload.success) {
      toast.error(t.invalidForm);
      return;
    }
    const body: CreateMeetingBody = payload.data;
    save.mutate(
      meeting
        ? {
            kind: 'update',
            id: meeting.id,
            original: meeting,
            body: { ...body, scope, occurrenceStart: meeting.occurrenceStart },
          }
        : { kind: 'create', body },
      {
        onSuccess: (saved) => {
          toast.success(meeting ? t.saved : t.created);
          if (saved && onSaved) onSaved(saved);
          else onClose();
        },
        onError: (error) => {
          if (error instanceof ApiError && error.code === ErrorCode.RESOURCE_BOOKING_CONFLICT)
            setConflict(true);
        },
      },
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent
        className="flex h-[min(44rem,88dvh)] flex-col overflow-hidden sm:max-w-xl"
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>{meeting ? t.editTitle : t.createTitle}</DialogTitle>
          <Button type="button" variant="ghost" size="icon" aria-label={t.close} onClick={onClose}>
            <X />
          </Button>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-x-hidden overflow-y-auto px-0.5 py-0.5 [&>*]:shrink-0">
          <Input
            className="h-8"
            value={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
            aria-label={t.meetingName}
            placeholder={t.nameHint}
            maxLength={MEETING_LIMITS.title}
          />
          {meeting?.recurrence ? <ScopePicker value={scope} onChange={setScope} /> : null}
          <MeetingPeriodFields draft={draft} patch={patch} single={single} />
          <MeetingGuests
            draft={draft}
            names={names}
            organizerId={meeting?.organizer.id ?? me?.id ?? ''}
            availability={availability.data}
            toggle={toggle}
          />
          <MeetingResources
            draft={draft}
            patch={patch}
            catalog={{ types, resources }}
            availability={availability.data}
            meeting={meeting}
          />
          {request ? (
            availability.data ? (
              <AvailabilityStrip
                draft={draft}
                data={availability.data}
                refreshing={availability.isFetching}
                names={names}
                catalog={resources}
                onPick={patch}
              />
            ) : (
              <div
                className="flex min-h-16 items-center gap-2 text-sm text-muted-foreground"
                aria-live="polite"
              >
                {availability.isError ? (
                  <>
                    {t.checkError}
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => void availability.refetch()}
                    >
                      {t.retry}
                    </Button>
                  </>
                ) : (
                  t.checking
                )}
              </div>
            )
          ) : !invalidDate && (draft.attendeeIds.length || draft.resources.length) ? (
            <p className="text-xs text-muted-foreground">{t.outOfRange}</p>
          ) : null}
          <MeetingReminders
            minutes={draft.reminderMinutes}
            onChange={(reminderMinutes) => patch({ reminderMinutes })}
          />
          <MeetingOptions draft={draft} patch={patch} invalidUrl={!!invalidUrl} />
        </div>
        {issue || busy || conflict ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-1 text-label text-danger"
          >
            {issue ?? t.resourceConflict}
            {canSkip && !issue ? (
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                onClick={() => submit('skip')}
              >
                {t.skip}
              </Button>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button
            type="button"
            disabled={disabled || busy || conflict}
            onClick={() => submit('fail')}
          >
            {meeting ? t.save : t.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
