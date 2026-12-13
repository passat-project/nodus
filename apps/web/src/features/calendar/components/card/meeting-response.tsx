import { Check, CircleHelp, X } from 'lucide-react';
import { useState } from 'react';
import { ui, type Meeting, type RespondMeetingBody } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { ScopeButton } from '../planner/scope-button.js';

const t = ui.calendar.meetings;
type ReplyScope = RespondMeetingBody['scope'];
const REPLY_SCOPES: readonly ReplyScope[] = ['this', 'all'];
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
  const [reason, setReason] = useState<string | null>(null);
  const respond = useMeetingMutation();
  const decline = (value: string | null) => {
    setReason(value);
    onWriting(value !== null);
  };
  const answer = (status: RespondMeetingBody['status'], scope: ReplyScope) => {
    respond.mutate(
      {
        kind: 'rsvp',
        id: meeting.id,
        body: {
          status,
          occurrenceStart: meeting.occurrenceStart,
          scope,
          ...(status === 'declined' && reason?.trim() ? { comment: reason.trim() } : {}),
        },
      },
      { onSuccess: () => decline(null) },
    );
  };
  return (
    <section className="flex flex-col gap-2 rounded-lg bg-muted/65 p-2.5">
      {reason === null ? (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t.response}>
          <span className="mr-auto px-1 text-label font-medium">{t.response}</span>
          {choices.map(({ status, Icon }) => {
            const active = meeting.rsvpStatus === status;
            // Отказ сначала спрашивает причину; охват серии выбирается уже при её отправке.
            return (
              <ScopeButton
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
                repeating={meeting.repeating && status !== 'declined'}
                question={t.seriesReply}
                scopes={REPLY_SCOPES}
                onPick={(scope) => (status === 'declined' ? decline('') : answer(status, scope))}
              >
                <Icon data-icon="inline-start" />
                {t.answer[status]}
              </ScopeButton>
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
          <ScopeButton
            disabled={respond.isPending}
            repeating={meeting.repeating}
            question={t.seriesReply}
            scopes={REPLY_SCOPES}
            onPick={(scope) => answer('declined', scope)}
          >
            {t.reply}
          </ScopeButton>
        </div>
      )}
    </section>
  );
}
