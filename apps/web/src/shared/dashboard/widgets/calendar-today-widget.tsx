import { ArrowUpRight, CalendarDays, Package } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { DEFAULT_CALENDAR_TIMEZONE, ui, type WidgetQueryPayload } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../lib/card-bridge.js';

const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_CALENDAR_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
});
type TodayData = Extract<WidgetQueryPayload, { kind: 'calendar_today' }>;

export function CalendarTodayWidget({ data, isEditing }: { data: TodayData; isEditing: boolean }) {
  const navigate = useNavigate();
  const t = ui.calendar.meetings;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {!data.items.length ? (
          <p className="my-auto text-sm text-muted-foreground">{t.widget.empty}</p>
        ) : null}
        {data.items.map((item) => {
          const Icon = item.kind === 'meeting' ? CalendarDays : Package;
          return (
            <button
              type="button"
              key={`${item.id}:${item.occurrenceStart ?? ''}`}
              className="flex shrink-0 items-start gap-2 rounded-lg px-1 py-1.5 text-left hover:bg-accent"
              disabled={isEditing}
              onClick={() =>
                openCardViaBridge({
                  kind: item.kind,
                  id: item.id,
                  occurrenceStart: item.occurrenceStart,
                })
              }
            >
              <span className="w-14 shrink-0 text-[13px] font-medium tabular-nums">
                {item.allDay ? t.allDay : clock.format(new Date(item.startsAt))}
              </span>
              <div
                className={cn(
                  'min-w-0 flex-1 border-l-2 border-primary/60 pl-2',
                  item.kind === 'booking' && 'border-success/60',
                  item.rsvpStatus === 'pending' && 'border-dashed',
                )}
              >
                <div className="text-sm font-medium break-words">{item.title}</div>
                {item.locationLabel ? (
                  <div className="text-xs break-words text-muted-foreground">
                    {item.locationLabel}
                  </div>
                ) : null}
                {item.rsvpStatus === 'pending' ? (
                  <div className="text-xs text-primary">{t.rsvp.pending}</div>
                ) : null}
              </div>
              <Icon aria-hidden className="mt-0.5 size-[0.8rem] shrink-0 text-muted-foreground" />
            </button>
          );
        })}
      </div>
      <Button
        type="button"
        variant="ghost"
        className="self-start"
        disabled={isEditing}
        onClick={() => void navigate({ to: '/calendar', search: {} })}
      >
        <ArrowUpRight data-icon="inline-start" />
        {t.widget.open}
      </Button>
    </div>
  );
}
