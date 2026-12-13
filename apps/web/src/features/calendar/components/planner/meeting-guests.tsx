import { UserRoundPlus, X } from 'lucide-react';
import {
  MEETING_LIMITS,
  ui,
  type CreateMeetingBody,
  type MeetingAvailability,
  type UserRef,
} from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';

const t = ui.calendar.meetings;
const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function MeetingGuests({
  draft,
  organizerId,
  names,
  availability,
  toggle,
}: {
  draft: CreateMeetingBody;
  organizerId: string;
  names: Map<string, UserRef>;
  availability?: MeetingAvailability;
  toggle: (id: string, person?: UserRef) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <NodeLabel label={t.attendees} />
      {draft.attendeeIds.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {draft.attendeeIds.map((id) => {
            const user = names.get(id);
            const person = availability?.users.find((u) => u.userId === id);
            const away = person?.absences.find(
              (a) => a.startsAt < draft.endsAt && a.endsAt > draft.startsAt,
            );
            const name = withoutPatronymic(user?.displayName ?? t.deleted);
            const status = away ? ui.absences.phrases[away.type] : null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => toggle(id)}
                aria-label={t.removeGuest(name)}
                className={cn(
                  'flex min-h-8 max-w-full items-center gap-1.5 rounded-lg bg-muted px-1.5 py-1 text-left text-label hover:bg-accent',
                  away && 'bg-warning/10',
                )}
              >
                <PersonAvatar name={name} avatarUrl={user?.avatarUrl} className="size-6 shrink-0" />
                <span className="flex min-w-0 flex-col break-words">
                  <span>{name}</span>
                  {status ? (
                    <span className="text-xs text-warning">
                      {away?.endDate
                        ? ui.absences.until(status, date.format(new Date(away.endDate)))
                        : status}
                    </span>
                  ) : null}
                </span>
                <X className="size-3 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </div>
      ) : null}
      {draft.attendeeIds.length < MEETING_LIMITS.guests ? (
        <PeoplePicker
          ariaLabel={t.addGuest}
          selectedIds={draft.attendeeIds}
          excludeIds={[organizerId]}
          multiple
          onToggle={toggle}
        >
          <button
            type="button"
            className="flex h-8 w-full items-center gap-2 rounded-lg border border-input px-2.5 text-sm text-muted-foreground hover:bg-accent/40"
          >
            <UserRoundPlus className="size-[0.8rem]" />
            {t.addGuest}
          </button>
        </PeoplePicker>
      ) : null}
    </section>
  );
}
