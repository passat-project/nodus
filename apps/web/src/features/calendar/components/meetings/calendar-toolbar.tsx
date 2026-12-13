import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { shiftCalendarDate, ui, type MeetingItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { TimelinePeriodPicker } from '../../../../shared/ui/timeline/timeline-period-picker.js';
import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import type { ListToolbarState } from '../../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import {
  MEETING_VIEWS,
  type CalendarControls,
  type Layer,
  type MeetingView,
} from '../../lib/meeting-calendar.js';
import { MEETING_LIST, meetingFilters, meetingPresets } from '../../lib/meeting-filters.js';
import { meetingColumns } from './meeting-list.js';
import { useCalendarSearch } from './calendar-search.js';

const t = ui.calendar.meetings;
const shortDay = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

function CalendarPeriod({ calendar, compact }: { calendar: CalendarControls; compact: boolean }) {
  const { anchor, view, navigate } = calendar;
  const label =
    view === 'list'
      ? ui.common.weekRange(
          shortDay.format(new Date(anchor)),
          shortDay.format(new Date(shiftCalendarDate(anchor, 29))),
        )
      : periodLabel(view, anchor);
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-0.5 tabular-nums @min-[840px]/bar:w-[14rem] @min-[840px]/bar:flex-none @min-[1040px]/bar:w-[17rem]"
      data-calendar-period
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t.previous}
        title={t.previous}
        onClick={() => calendar.shift(-1)}
      >
        <ChevronLeft />
      </Button>
      <div
        className={
          compact
            ? 'flex min-w-0 flex-1 [&_span]:whitespace-normal'
            : 'flex min-w-0 flex-1 [&_span]:whitespace-normal [&_span]:text-base [&_span]:font-semibold'
        }
      >
        <TimelinePeriodPicker
          scale={view === 'list' ? 'week' : view}
          anchor={anchor}
          label={label}
          onPick={navigate}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t.next}
        title={t.next}
        onClick={() => calendar.shift(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}

export function CalendarToolbar({
  calendar,
  toolbar,
  compact,
  layers,
  items,
  ready,
  canRead,
  userId,
}: {
  calendar: CalendarControls;
  toolbar: ListToolbarState;
  compact: boolean;
  layers: Layer[];
  items: MeetingItem[];
  ready: boolean;
  canRead: boolean;
  userId: string;
}) {
  const assist = useCalendarSearch({ calendar, toolbar, items, ready, canRead, userId });
  const create = (
    <Button
      type="button"
      aria-label={ui.common.create}
      title={t.createTitle}
      onClick={() => calendar.create(calendar.anchor)}
    >
      <Plus data-icon="inline-start" />
      <span className="hidden @min-[485px]/bar:inline">{ui.common.create}</span>
    </Button>
  );
  const period = <CalendarPeriod calendar={calendar} compact={compact} />;
  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {calendar.view === 'list' && !compact ? (
        <ViewSettings viewKey={MEETING_LIST} defs={meetingColumns} />
      ) : null}
      <Button
        type="button"
        variant="ghost"
        aria-label={t.today}
        title={t.today}
        className="px-2"
        onClick={() => calendar.navigate(calendar.today)}
      >
        <CalendarDays className="size-[0.8rem] @min-[455px]/bar:hidden" />
        <span className="hidden @min-[455px]/bar:inline">{t.today}</span>
      </Button>
      <Select
        value={calendar.view}
        onValueChange={(v) => calendar.navigate(calendar.anchor, v as MeetingView)}
      >
        <SelectTrigger
          className="h-8 w-auto shrink-0 @min-[1020px]/bar:w-28"
          aria-label={t.viewLabel}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="w-auto min-w-48">
          <SelectGroup>
            {MEETING_VIEWS.map((view) => (
              <SelectItem key={view} value={view}>
                {t.views[view]}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
  return (
    <div className="@container/bar shrink-0" data-meeting-toolbar>
      <div className="flex min-w-0 items-center gap-3 md:h-14 md:pr-4 md:pl-3">
        {!compact ? period : null}
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={meetingFilters(layers)}
          builtinPresets={meetingPresets}
          searchPlaceholder={canRead ? t.search : t.meetingSearch}
          searchAssist={assist}
          left={create}
          mobileInlineStart={create}
          right={!compact ? actions : null}
        />
      </div>
      {compact ? (
        <div className="flex min-h-10 items-center gap-1 px-2 pb-1">
          {period}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
