import { Cake, Flag } from 'lucide-react';
import type { CSSProperties } from 'react';
import { ui, type MeetingItem } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../../../shared/lib/card-bridge.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import type { CalendarDay } from '../../lib/meeting-calendar.js';
import { laneWindow, type LaneEntry } from '../../lib/meeting-lanes.js';
import { AgendaChip, DraggableChip } from './agenda-chip.js';

const t = ui.calendar.meetings;
const flag =
  'flex w-full min-w-0 items-center gap-1 rounded-md px-1.5 text-left text-label hover:bg-accent';

function Birthday({ person, full }: { person: CalendarDay['birthdays'][number]; full?: boolean }) {
  const label = t.birthday(person.user.displayName);
  return (
    <button
      type="button"
      className={cn(flag, full ? 'min-h-5 py-0.5' : 'h-5')}
      title={label}
      aria-label={label}
      onClick={() => openCardViaBridge({ kind: 'employee', id: person.user.id })}
    >
      <Cake className="size-[0.8rem] shrink-0 text-chart-4" />
      <span className={cn('min-w-0', full ? 'break-words' : 'line-clamp-1')}>
        {person.user.displayName}
      </span>
    </button>
  );
}

/** Крайний срок отмечается только в день дедлайна, коротким флажком. */
function Deadline({ task, full }: { task: CalendarDay['deadlines'][number]; full?: boolean }) {
  return (
    <button
      type="button"
      className={cn(flag, full ? 'min-h-5 py-0.5' : 'h-5')}
      title={task.title}
      aria-label={`${t.deadline(task.number)}: ${task.title}`}
      onClick={() => openCardViaBridge({ kind: 'task', id: task.id })}
    >
      <Flag className="size-3 shrink-0 text-warning" />
      <span className="min-w-0 break-words tabular-nums">
        {full ? `${t.deadline(task.number)} · ${task.title}` : `№${task.number}`}
      </span>
    </button>
  );
}

function DayMore({
  day,
  events,
  count,
  className,
  style,
}: {
  day: CalendarDay;
  events: MeetingItem[];
  count: number;
  className?: string;
  style: CSSProperties;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          style={style}
          className={cn(
            'relative mx-1 self-start justify-self-start rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
            className,
          )}
        >
          {t.more(count)}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-[min(19rem,90vw)] flex-col gap-1 overflow-y-auto p-2"
      >
        <p className="px-1.5 py-1 text-sm font-semibold">{periodLabel('day', day.date)}</p>
        {day.birthdays.map((person) => (
          <Birthday key={person.user.id} person={person} full />
        ))}
        {day.deadlines.map((task) => (
          <Deadline key={task.id} task={task} full />
        ))}
        {events.map((item, index) => (
          <AgendaChip key={index} item={item} full />
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Записи строки дней поверх её сетки: встреча на несколько дней — одна полоса через колонки.
 * Компонент отдаёт элементы сетки родителя: колонки — дни, строки — дорожки, начиная с `row`,
 * последняя строка — «Ещё N» со списком всего дня.
 */
export function LaneItems({
  days,
  entries,
  limit,
  row,
  column = 1,
  drag = false,
  passive = false,
  joined = true,
  events = (day) => day.events,
  className,
}: {
  days: CalendarDay[];
  entries: LaneEntry[];
  /** Сколько дорожек видно; остальные записи уходят в «Ещё N». */
  limit: number;
  /** Номер строки сетки для первой дорожки и номер колонки для первого дня. */
  row: number;
  column?: number;
  /** Свои встречи можно взять и перенести на другой день. */
  drag?: boolean;
  /** Идёт выделение периода протяжкой: записи не перехватывают указатель у ячеек дней. */
  passive?: boolean;
  /** Полоса, уходящая за край строки, рисуется срезанной (в одном дне — нет). */
  joined?: boolean;
  /** Встречи дня для списка «Ещё N» (в шапке недели — только те, что идут полосой). */
  events?: (day: CalendarDay) => MeetingItem[];
  className?: string;
}) {
  const { visible, hidden, pinned } = laneWindow(entries, limit, days.length);
  return (
    <>
      {visible.map((entry) => {
        const { content, before, after } = entry;
        const span = entry.to - entry.from + 1;
        let body;
        if (content.kind === 'birthday') body = <Birthday person={content.person} />;
        else if (content.kind === 'deadline') body = <Deadline task={content.task} />;
        else {
          const { item, state } = content;
          const edges = { state, before, after, joined };
          body =
            drag &&
            state !== 'slot' &&
            !item.opaqueBusy &&
            item.canEdit &&
            !item.id.startsWith('temp-') ? (
              <DraggableChip item={item} date={days[entry.from]!.date} span={span} {...edges} />
            ) : (
              <AgendaChip item={item} {...edges} />
            );
        }
        return (
          <div
            key={entry.key}
            data-lane-entry={entry.lane}
            data-lane-span={span}
            className={cn(
              // relative: записи рисуются выше кнопки создания, растянутой на всю ячейку дня.
              'relative min-w-0 px-1',
              before && joined && 'pl-0',
              after && joined && 'pr-0',
              passive && 'pointer-events-none',
              className,
            )}
            style={{
              gridColumn: `${column + entry.from} / span ${span}`,
              gridRow: row + (entry === pinned ? limit : entry.lane),
            }}
          >
            {body}
          </div>
        );
      })}
      {days.map((day, index) =>
        hidden[index] ? (
          <DayMore
            key={day.date}
            day={day}
            events={events(day)}
            count={hidden[index]}
            className={cn(className, passive && 'pointer-events-none')}
            style={{ gridColumn: column + index, gridRow: row + limit }}
          />
        ) : null,
      )}
    </>
  );
}
