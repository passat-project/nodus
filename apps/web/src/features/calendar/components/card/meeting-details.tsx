import {
  ArrowUpRight,
  CalendarClock,
  FolderKanban,
  ListChecks,
  Repeat2,
  Video,
} from 'lucide-react';
import { ui, meetingUrlSchema, type Meeting, type MeetingInterval } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useProjectsList } from '../../../../shared/api/projects-list.js';
import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import {
  bookingEndDateMinsk,
  formatBookingBarPeriod,
  isoToMinskParts,
} from '../../lib/booking-timeline.js';
import { reminderText } from '../../lib/meeting-draft.js';

const t = ui.calendar.meetings;
type Schedule = MeetingInterval & Partial<Pick<Meeting, 'recurrence' | 'allDay'>>;

export function MeetingWhen({ meeting }: { meeting: Schedule }) {
  const date = isoToMinskParts(meeting.startsAt).date;
  const last = bookingEndDateMinsk(date, meeting.endsAt);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
      <span className="inline-flex items-center gap-2">
        <CalendarClock className="size-[0.9rem] text-muted-foreground" />
        {meeting.allDay
          ? `${periodLabel('day', date)}${last && date !== last ? ` – ${periodLabel('day', last)}` : ''} · ${t.allDay}`
          : formatBookingBarPeriod(meeting.startsAt, meeting.endsAt).full}
      </span>
      {meeting.recurrence ? (
        <span className="inline-flex items-center gap-1.5 text-label text-muted-foreground">
          <Repeat2 className="size-[0.8rem]" />
          {t.frequency[meeting.recurrence.frequency]}
        </span>
      ) : null}
    </div>
  );
}

export function MeetingDetails({ meeting }: { meeting: Meeting }) {
  const projects = useProjectsList({ enabled: !!meeting.projectId });
  const project = projects.data?.items.find((p) => p.id === meeting.projectId);
  return (
    <>
      {meeting.resources.length ? (
        <section className="flex flex-col gap-1.5">
          <NodeLabel label={t.resources} />
          {meeting.resources.map((r) => {
            const lost = ['rejected', 'cancelled', 'skipped'].includes(r.status);
            const status =
              r.status === 'skipped'
                ? t.skipped
                : r.status === 'outside_horizon'
                  ? t.outsideHorizon
                  : ui.calendar.bookingCard.statuses[r.status];
            return (
              <div key={r.resourceId} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={!r.bookingId}
                    onClick={() =>
                      r.bookingId && openCardViaBridge({ kind: 'booking', id: r.bookingId })
                    }
                    className="inline-flex min-w-0 items-center gap-1 text-left text-sm font-medium break-words enabled:hover:text-primary"
                  >
                    {r.resourceName}
                    {r.linkedChildBooking ? ` · ${r.linkedChildBooking.resourceName}` : ''}
                    {r.bookingId ? (
                      <ArrowUpRight className="size-[0.8rem] shrink-0 text-muted-foreground" />
                    ) : null}
                  </button>
                  <NodeChip
                    tone={lost ? 'danger' : r.status === 'confirmed' ? 'success' : 'warning'}
                  >
                    {status}
                  </NodeChip>
                </div>
                {lost && !meeting.cancelledAt ? (
                  <p className="text-label text-warning">{t.resourceProblem}</p>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <NodeLabel label={t.attendees} />
        {meeting.attendees.map(({ user, status, comment }) => {
          const organizer = user.id === meeting.organizer.id;
          return (
            <div key={user.id} className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm hover:text-primary"
                onClick={() => openCardViaBridge({ kind: 'employee', id: user.id })}
              >
                <PersonAvatar
                  name={user.displayName}
                  avatarUrl={user.avatarUrl}
                  className="size-6 shrink-0"
                  decorative
                />
                <span className="flex min-w-0 flex-col break-words">
                  {withoutPatronymic(user.displayName)}
                  {comment ? (
                    <span className="text-xs text-muted-foreground">{comment}</span>
                  ) : null}
                </span>
              </button>
              <span
                className={cn(
                  'text-label text-muted-foreground',
                  !organizer && status === 'accepted' && 'text-success',
                  status === 'declined' && 'text-danger',
                  status === 'tentative' && 'text-warning',
                )}
              >
                {organizer ? t.organizer : t.rsvp[status]}
              </span>
            </div>
          );
        })}
      </section>
      {meeting.description ? (
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
          {meeting.description}
        </p>
      ) : null}
      {meeting.meetingUrl || project || meeting.taskId ? (
        <div className="flex flex-wrap items-center gap-1">
          {meeting.meetingUrl && meetingUrlSchema.safeParse(meeting.meetingUrl).success ? (
            <Button variant="ghost" asChild>
              <a href={meeting.meetingUrl} target="_blank" rel="noopener noreferrer">
                <Video data-icon="inline-start" />
                {t.join}
              </a>
            </Button>
          ) : null}
          {project ? (
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-8 text-left whitespace-normal"
              onClick={() => openCardViaBridge({ kind: 'project', id: project.id })}
            >
              <FolderKanban data-icon="inline-start" />
              {project.name}
            </Button>
          ) : null}
          {meeting.taskId ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => openCardViaBridge({ kind: 'task', id: meeting.taskId! })}
            >
              <ListChecks data-icon="inline-start" />
              {t.task}
            </Button>
          ) : null}
        </div>
      ) : null}
      {meeting.reminderMinutes.length ? (
        <p className="text-label text-muted-foreground">
          {t.reminder}: {meeting.reminderMinutes.map(reminderText).join(', ')}
        </p>
      ) : null}
    </>
  );
}
