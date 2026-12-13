import { Check, CircleHelp, X } from 'lucide-react';
import { useState } from 'react';
import {
  ui,
  type Meeting,
  type ResourceBookingScope,
  type RespondMeetingBody,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { ScopePicker } from '../planner/scope-picker.js';

const t = ui.calendar.meetings;
const choices = [
  { status: 'accepted', Icon: Check },
  { status: 'tentative', Icon: CircleHelp },
  { status: 'declined', Icon: X },
] as const;

export function MeetingResponse({
  meeting,
  onWriting,
}: {
  meeting: Meeting;
  onWriting: (writing: boolean) => void;
}) {
  const [scope, setScope] = useState<ResourceBookingScope>('this');
  const [reason, setReason] = useState<string | null>(null);
  const respond = useMeetingMutation();
  const decline = (value: string | null) => {
    setReason(value);
    onWriting(value !== null);
  };
  const answer = (status: RespondMeetingBody['status']) => {
    respond.mutate(
      {
        kind: 'rsvp',
        id: meeting.id,
        body: {
          status,
          occurrenceStart: meeting.occurrenceStart,
          scope: scope === 'all' ? 'all' : 'this',
          ...(status === 'declined' && reason?.trim() ? { comment: reason.trim() } : {}),
        },
      },
      { onSuccess: () => decline(null) },
    );
  };
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-muted/65 p-2.5">
      {meeting.repeating ? <ScopePicker value={scope} onChange={setScope} reply /> : null}
      {reason === null ? (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t.response}>
          <span className="mr-auto px-1 text-label font-medium">{t.response}</span>
          {choices.map(({ status, Icon }) => {
            const active = meeting.rsvpStatus === status;
            return (
              <Button
                type="button"
                key={status}
                variant={
                  status === 'accepted' && (active || meeting.rsvpStatus === 'pending')
                    ? 'default'
                    : 'ghost'
                }
                aria-pressed={active}
                disabled={respond.isPending}
                className={cn(
                  'px-2',
                  active && status === 'tentative' && 'bg-warning/10 text-warning',
                  active && status === 'declined' && 'bg-danger/10 text-danger',
                )}
                onClick={() => (status === 'declined' ? decline('') : answer(status))}
              >
                <Icon data-icon="inline-start" />
                {t.answer[status]}
              </Button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            aria-label={t.declineReason}
            placeholder={t.declineReason}
            value={reason}
            maxLength={300}
            className="h-8 min-w-40 flex-1"
            onChange={(e) => decline(e.target.value)}
          />
          <Button type="button" variant="ghost" onClick={() => decline(null)}>
            {t.cancel}
          </Button>
          <Button type="button" disabled={respond.isPending} onClick={() => answer('declined')}>
            {t.reply}
          </Button>
        </div>
      )}
    </section>
  );
}
