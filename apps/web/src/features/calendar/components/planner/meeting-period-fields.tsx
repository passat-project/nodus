import { CalendarDays } from 'lucide-react';
import { useRef } from 'react';
import {
  recurrenceFrequencySchema,
  shiftCalendarDate,
  ui,
  type CreateMeetingBody,
  type MeetingInterval,
  type RecurrenceFrequency,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { localIsoDay } from '../../../../shared/lib/local-day.js';
import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { isoToMinskParts, minskDateTimeToIso } from '../../lib/booking-timeline.js';
import {
  allDayRange,
  moveStart,
  pickerDate,
  pickerIso,
  type PatchMeeting,
} from '../../lib/meeting-draft.js';
import { CheckRow } from './check-row.js';

const t = ui.calendar.meetings;
const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function Boundary({
  label,
  iso,
  allDay,
  onChange,
}: {
  label: string;
  iso: string;
  allDay: boolean;
  onChange: (iso: string) => void;
}) {
  const value = pickerDate(iso);
  return (
    <PanelField label={label}>
      <DateTimePicker
        ariaLabel={label}
        value={value}
        onChange={(date) => {
          if (date) onChange(pickerIso(date));
        }}
        withTime={!allDay}
        showQuickOptions={false}
      >
        <button
          type="button"
          className="flex min-h-8 w-full items-center gap-2 rounded-lg border border-input px-2.5 text-left text-sm tabular-nums hover:bg-accent/40"
        >
          <CalendarDays className="size-[0.8rem] shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">{fmt.format(value)}</span>
          {!allDay ? <span className="font-medium">{isoToMinskParts(iso).time}</span> : null}
        </button>
      </DateTimePicker>
    </PanelField>
  );
}

/** Поля начала и окончания. У встречи на весь день окончание — её последний день, а не полночь следующего. */
export function PeriodBoundaries({
  startsAt,
  endsAt,
  allDay,
  onChange,
}: MeetingInterval & { allDay: boolean; onChange: (period: MeetingInterval) => void }) {
  const dayEnd = new Date(Date.parse(endsAt) - 60_000).toISOString();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Boundary
        label={t.start}
        iso={startsAt}
        allDay={allDay}
        onChange={(value) => onChange(moveStart({ startsAt, endsAt }, value))}
      />
      <Boundary
        label={t.end}
        iso={allDay ? dayEnd : endsAt}
        allDay={allDay}
        onChange={(value) =>
          onChange({
            startsAt,
            endsAt: allDay ? new Date(Date.parse(value) + 86_400_000).toISOString() : value,
          })
        }
      />
    </div>
  );
}

export function MeetingPeriodFields({
  draft,
  patch,
  single,
}: {
  draft: CreateMeetingBody;
  patch: PatchMeeting;
  single: boolean;
}) {
  const { startsAt, endsAt, allDay, recurrence } = draft;
  const savedHours = useRef({ time: '09:00', duration: 3_600_000 });
  const day = isoToMinskParts(startsAt).date;
  const selectFrequency = (value: string) => {
    const weekday = new Date(day).getUTCDay();
    const adjust = value === 'weekdays' && (weekday === 0 || weekday === 6);
    patch({
      recurrence:
        value === 'none'
          ? null
          : { interval: 1, frequency: value as RecurrenceFrequency, until: recurrence?.until },
      ...(adjust
        ? moveStart(
            draft,
            minskDateTimeToIso(
              shiftCalendarDate(day, weekday ? 2 : 1),
              isoToMinskParts(startsAt).time,
            ),
          )
        : {}),
    });
  };
  return (
    <>
      <PeriodBoundaries startsAt={startsAt} endsAt={endsAt} allDay={allDay} onChange={patch} />
      <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-2">
        <CheckRow
          title={t.allDay}
          checked={allDay}
          onChange={(checked) => {
            if (checked) {
              savedHours.current = {
                time: isoToMinskParts(startsAt).time,
                duration: Date.parse(endsAt) - Date.parse(startsAt),
              };
              patch({ ...allDayRange(draft), allDay: true });
            } else {
              const start = minskDateTimeToIso(day, savedHours.current.time);
              patch({
                startsAt: start,
                endsAt: new Date(Date.parse(start) + savedHours.current.duration).toISOString(),
                allDay: false,
              });
            }
          }}
        />
        {!single ? (
          <div className="flex min-w-0 items-center gap-2">
            <Select value={recurrence?.frequency ?? 'none'} onValueChange={selectFrequency}>
              <SelectTrigger className="h-8 min-w-0 flex-1" aria-label={t.repeat}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="none">{t.frequency.none}</SelectItem>
                  {recurrenceFrequencySchema.options.map((v) => (
                    <SelectItem key={v} value={v}>
                      {t.frequency[v]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {recurrence ? (
              <DateTimePicker
                withTime={false}
                minDate={day}
                ariaLabel={t.repeatUntil}
                clearLabel={t.noEnd}
                value={recurrence.until ? pickerDate(recurrence.until) : null}
                onChange={(date) =>
                  patch({
                    recurrence: {
                      ...recurrence,
                      until: date ? minskDateTimeToIso(localIsoDay(date)!, '23:59') : null,
                    },
                  })
                }
              >
                <button
                  type="button"
                  className="flex h-8 shrink-0 items-center rounded-lg border border-input px-2.5 text-sm tabular-nums hover:bg-accent/40"
                >
                  {recurrence.until
                    ? t.untilDate(shortDate.format(pickerDate(recurrence.until)))
                    : t.noEndShort}
                </button>
              </DateTimePicker>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
