import { CalendarDays, Inbox, Plus, Settings } from 'lucide-react';
import { shiftCalendarDate, ui, type MeetingItem, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';

import { TimelinePeriodNav } from '../../../../shared/ui/timeline/timeline-period-nav.js';
import { rangeLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import type { FilterWorkspaceState } from '../../../../shared/views/use-filter-workspace.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import {
  MEETING_VIEWS,
  type CalendarControls,
  type MeetingView,
} from '../../lib/meeting-calendar.js';
import {
  MEETING_LIST,
  meetingPresets,
  meetingSearchPlaceholder,
} from '../../lib/meeting-filters.js';
import { meetingColumns } from './meeting-list.js';
import { useCalendarSearch } from './calendar-search.js';

const t = ui.calendar.meetings;

/**
 * Период календаря. Место под подпись своё у каждого вида и равно самой широкой подписи
 * этого вида: стрелки стоят вплотную к дате и не двигаются, пока период листают.
 * На телефоне блок занимает целую строку, стрелки прижаты к её краям: подпись недели
 * с двумя датами иначе переносится на две строки.
 */
function CalendarPeriod({ calendar, narrow }: { calendar: CalendarControls; narrow: boolean }) {
  const { anchor, view, navigate } = calendar;
  return (
    <TimelinePeriodNav
      className={narrow ? 'w-full' : 'shrink-0'}
      scale={view === 'list' ? 'week' : view}
      anchor={anchor}
      label={view === 'list' ? rangeLabel(anchor, shiftCalendarDate(anchor, 29)) : undefined}
      stretch={narrow}
      onShift={calendar.shift}
      onPick={navigate}
    />
  );
}

export function CalendarToolbar({
  calendar,
  toolbar,
  filterDefs,
  compact,
  narrow,
  items,
  ready,
  canRead,
  userId,
  invitationsUnread,
  onOpenInvitations,
  onOpenSettings,
}: {
  calendar: CalendarControls;
  toolbar: FilterWorkspaceState;
  filterDefs: FilterFieldDef<unknown>[];
  compact: boolean;
  /** Телефон: период растягивается на остаток строки, подпись может переноситься. */
  narrow: boolean;
  items: MeetingItem[];
  ready: boolean;
  canRead: boolean;
  userId: string;
  invitationsUnread?: UnreadBuckets;
  onOpenInvitations?: () => void;
  onOpenSettings?: () => void;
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
  const period = <CalendarPeriod calendar={calendar} narrow={narrow} />;
  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {onOpenInvitations ? (
        <Button
          type="button"
          variant="ghost"
          aria-label={t.invitations}
          title={t.invitations}
          className="gap-1.5 px-2"
          data-open-invitations-btn
          onClick={onOpenInvitations}
        >
          <Inbox className="size-[0.8rem] shrink-0" />
          <span className="hidden @min-[1040px]/bar:inline">{t.invitations}</span>
          {hasAnyUnread(invitationsUnread) ? (
            <PriorityCountBadge unread={invitationsUnread} size="sm" />
          ) : null}
        </Button>
      ) : null}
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
        onValueChange={(v) =>
          calendar.selectView
            ? calendar.selectView(v as MeetingView)
            : calendar.navigate(calendar.anchor, v as MeetingView)
        }
      >
        <SelectTrigger
          className="h-8 w-auto shrink-0 @min-[1120px]/bar:w-28"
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
      {onOpenSettings ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={ui.calendar.workCalendar.settingsButton}
          title={ui.calendar.workCalendar.settingsButton}
          data-open-calendar-settings-btn
          onClick={onOpenSettings}
        >
          <Settings className="size-4" strokeWidth={1.75} />
        </Button>
      ) : null}
    </div>
  );
  return (
    <div className="@container/bar shrink-0" data-meeting-toolbar>
      <div className="flex min-w-0 items-center gap-2 md:h-14 md:pr-4 md:pl-3">
        {!compact ? period : null}
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          workspace={toolbar}
          defs={filterDefs}
          builtinPresets={meetingPresets}
          searchPlaceholder={meetingSearchPlaceholder(canRead, narrow)}
          searchAssist={assist}
          left={create}
          mobileInlineStart={create}
          right={!compact ? actions : null}
        />
      </div>
      {compact ? (
        <div className="flex min-h-10 flex-wrap items-center gap-1 px-2 pb-1">
          {period}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
