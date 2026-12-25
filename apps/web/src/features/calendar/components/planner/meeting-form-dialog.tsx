import { X } from 'lucide-react';
import { useState } from 'react';
import {
  ErrorCode,
  MEETING_LIMITS,
  createMeetingBodySchema,
  ui,
  updateMeetingBodySchema,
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
import { availabilityRows } from '../../lib/availability-rows.js';
import {
  availabilityRequest,
  meetingDraft,
  missingResourceField,
  resourceFormIssue,
  sameRecurrence,
  type PatchMeeting,
} from '../../lib/meeting-draft.js';
import { AvailabilityPanel } from './availability-panel.js';
import { MeetingGuests } from './meeting-guests.js';
import { MeetingOptions } from './meeting-options.js';
import { MeetingPeriodFields } from './meeting-period-fields.js';
import { MeetingReminders } from './meeting-reminders.js';
import { MeetingResources } from './meeting-resources.js';
import { ScopeButton } from './scope-button.js';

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
  const [conflict, setConflict] = useState(false);
  const [names, setNames] = useState(() => {
    const map = new Map<string, UserRef>();
    if (me) map.set(me.id, { id: me.id, displayName: me.displayName, avatarUrl: null });
    if (initialGuest) map.set(initialGuest.id, initialGuest);
    for (const { user } of meeting?.attendees ?? []) map.set(user.id, user);
    return map;
  });
  const save = useMeetingMutation();
  const typesQuery = useResourceTypes();
  const resourcesQuery = useResources();
  const types = typesQuery.data ?? [];
  const resources = resourcesQuery.data ?? [];
  const catalogReady = !typesQuery.isPending && !resourcesQuery.isPending;
  const request = availabilityRequest(draft, meeting);
  const availability = useMeetingAvailability(request);
  const patch: PatchMeeting = (value) => {
    setConflict(false);
    setDraft((previous) => ({ ...previous, ...value }));
  };
  function toggle(id: string, user?: UserRef) {
    const invited = draft.attendeeIds.includes(id);
    if (!invited && draft.attendeeIds.length >= MEETING_LIMITS.guests) {
      toast.error(t.guestLimit(MEETING_LIMITS.guests));
      return;
    }
    if (user) setNames((prev) => new Map(prev).set(id, user));
    patch({
      attendeeIds: invited
        ? draft.attendeeIds.filter((item) => item !== id)
        : [...draft.attendeeIds, id],
    });
  }
  const organizerId = meeting?.organizer.id ?? me?.id ?? '';

  // У серии охват правки спрашивает кнопка сохранения. При добавлении повтора к одиночной встрече
  // отправляется `scope: 'all'`, а унести за дату окончания повторов можно только одно вхождение.
  const rule = meeting?.recurrence;
  const ruleChanged = !!rule && !sameRecurrence(draft.recurrence, rule);
  const startMs = Date.parse(draft.startsAt);
  const endMs = Date.parse(draft.endsAt);
  const invalidDate =
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs ||
    endMs - startMs > MEETING_LIMITS.maxDurationDays * 86_400_000;
  const invalidRepeat = !!draft.recurrence?.until && Date.parse(draft.recurrence.until) < startMs;
  const scopes: ResourceBookingScope[] = ruleChanged
    ? ['following', 'all']
    : invalidRepeat
      ? ['this']
      : ['this', 'following', 'all'];
  const checked = availability.stale ? undefined : availability.data;
  const busy = checked?.resources.some((r) => !r.available || r.linked?.available === false);
  const resourceIssue = catalogReady ? resourceFormIssue(draft, resources, types) : null;
  const issue = invalidDate
    ? t.invalidPeriod
    : invalidRepeat && (!rule || ruleChanged)
      ? t.invalidRepeat
      : resourceIssue === 'unavailable'
        ? t.resourceUnavailableHint
        : resourceIssue === 'missing_fields'
          ? t.missingResourceFields
          : null;
  const canSkip = !!draft.recurrence && (busy || conflict);
  const disabled =
    !draft.title.trim() ||
    !!issue ||
    missingResourceField(draft, resources, types) ||
    save.isPending;

  /** Валидирует форму по схеме создания/правки и отправляет мутацию встречи. */
  function submit(conflictPolicy: 'skip' | 'fail', scope: ResourceBookingScope) {
    if (meeting) {
      // При добавлении правила повторения к одиночной встрече отправляем `recurrence` с `scope: 'all'`.
      // При правке одного вхождения серии или неизменном правиле не шлём `recurrence`,
      // чтобы перенос отдельного дня за `until` серии проходил валидацию без сбоя.
      const { recurrence: draftRecurrence, ...rest } = draft;
      const addingRecurrence = !rule && draftRecurrence !== null;
      const effectiveScope: ResourceBookingScope = addingRecurrence ? 'all' : scope;
      const includeRecurrence = addingRecurrence || (effectiveScope !== 'this' && ruleChanged);
      const candidate = {
        ...rest,
        ...(includeRecurrence ? { recurrence: draftRecurrence } : {}),
        conflictPolicy,
        scope: effectiveScope,
        occurrenceStart: meeting.occurrenceStart,
      };
      const parsed = updateMeetingBodySchema.safeParse(candidate);
      if (!parsed.success) {
        toast.error(t.invalidForm);
        return;
      }
      save.mutate(
        { kind: 'update', id: meeting.id, original: meeting, body: parsed.data },
        {
          onSuccess: (saved) => {
            toast.success(t.saved);
            if (saved && onSaved) onSaved(saved);
            else onClose();
          },
          onError: (error) => {
            if (error instanceof ApiError && error.code === ErrorCode.RESOURCE_BOOKING_CONFLICT)
              setConflict(true);
          },
        },
      );
      return;
    }
    const payload = createMeetingBodySchema.safeParse({ ...draft, conflictPolicy });
    if (!payload.success) {
      toast.error(t.invalidForm);
      return;
    }
    const body: CreateMeetingBody = payload.data;
    save.mutate(
      { kind: 'create', body },
      {
        onSuccess: (saved) => {
          toast.success(t.created);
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
        className="flex h-[min(44rem,92dvh)] flex-col overflow-hidden sm:max-w-xl xl:max-w-[min(64rem,calc(100%_-_2rem))]"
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
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto xl:flex-row xl:overflow-hidden">
          <div
            className="flex min-w-0 shrink-0 flex-col gap-3.5 px-0.5 py-0.5 xl:w-[28rem] xl:overflow-y-auto [&>*]:shrink-0"
            data-meeting-fields
          >
            <Input
              className="h-8"
              value={draft.title}
              onChange={(e) => patch({ title: e.target.value })}
              aria-label={t.meetingName}
              placeholder={t.nameHint}
              maxLength={MEETING_LIMITS.title}
            />
            <MeetingPeriodFields draft={draft} patch={patch} />
            <MeetingGuests draft={draft} names={names} organizerId={organizerId} toggle={toggle} />
            <MeetingResources
              draft={draft}
              patch={patch}
              catalog={{ types, resources }}
              catalogReady={catalogReady}
              meeting={meeting}
            />
            <MeetingReminders
              minutes={draft.reminderMinutes}
              onChange={(reminderMinutes) => patch({ reminderMinutes })}
            />
            <MeetingOptions draft={draft} patch={patch} />
          </div>
          <AvailabilityPanel
            className="xl:min-h-0 xl:flex-1 xl:shrink"
            draft={draft}
            rows={availabilityRows(
              draft,
              organizerId,
              names,
              { types, resources },
              availability.data,
            )}
            data={availability.data}
            stale={availability.stale}
            failed={availability.failed}
            limited={!request && !invalidDate}
            retry={() => void availability.refetch()}
            onPick={patch}
          />
        </div>
        <DialogFooter className="sm:items-center">
          {issue || busy || conflict ? (
            <div
              role="alert"
              className="order-last flex min-w-0 flex-wrap items-center gap-x-2 text-label text-danger sm:order-none sm:mr-auto"
            >
              {issue ?? t.resourceConflict}
              {canSkip && !issue ? (
                <ScopeButton
                  variant="ghost"
                  disabled={disabled}
                  repeating={!!rule}
                  question={t.seriesEdit}
                  scopes={['following', 'all']}
                  onPick={(scope) => submit('skip', scope)}
                >
                  {t.skip}
                </ScopeButton>
              ) : null}
            </div>
          ) : null}
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.cancel}
          </Button>
          <ScopeButton
            disabled={disabled || busy || conflict}
            repeating={!!rule}
            question={t.seriesEdit}
            scopes={scopes}
            onPick={(scope) => submit('fail', scope)}
          >
            {meeting ? t.save : t.create}
          </ScopeButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
