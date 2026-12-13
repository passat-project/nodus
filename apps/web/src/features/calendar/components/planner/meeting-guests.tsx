import { ChevronDown, UserRoundPlus } from 'lucide-react';
import { ui, type CreateMeetingBody, type UserRef } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';

const t = ui.calendar.meetings;
const VISIBLE = 10;
export const PLANNER_FIELD =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input px-2.5 text-left text-sm transition-colors hover:bg-accent/40';

/** Поле постоянной высоты: выбранные видны аватарами, а отметки стоят в самом списке сотрудников. */
export function MeetingGuests({
  draft,
  organizerId,
  names,
  toggle,
}: {
  draft: CreateMeetingBody;
  organizerId: string;
  names: Map<string, UserRef>;
  toggle: (id: string, person?: UserRef) => void;
}) {
  const guests = draft.attendeeIds.map((id) => ({
    id,
    name: withoutPatronymic(names.get(id)?.displayName ?? t.deleted),
    avatarUrl: names.get(id)?.avatarUrl ?? null,
  }));
  const hidden = Math.max(0, guests.length - VISIBLE);
  return (
    <PanelField label={t.attendees}>
      <PeoplePicker
        ariaLabel={t.addGuest}
        selectedIds={draft.attendeeIds}
        excludeIds={[organizerId]}
        multiple
        onToggle={toggle}
      >
        <button type="button" className={PLANNER_FIELD} data-meeting-guests>
          {guests.length ? (
            <>
              <span className="flex shrink-0 items-center -space-x-1">
                {guests.slice(0, VISIBLE).map((guest) => (
                  <PersonAvatar
                    key={guest.id}
                    name={guest.name}
                    avatarUrl={guest.avatarUrl}
                    className="size-6 shrink-0 ring-2 ring-popover"
                  />
                ))}
              </span>
              {hidden ? <CountBadge count={hidden} prefix="+" tone="muted" size="md" /> : null}
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {guests.length === 1 ? guests[0]!.name : t.guestCount(guests.length)}
              </span>
            </>
          ) : (
            <>
              <UserRoundPlus className="size-[0.8rem] shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 text-muted-foreground">{t.addGuest}</span>
            </>
          )}
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PeoplePicker>
    </PanelField>
  );
}
