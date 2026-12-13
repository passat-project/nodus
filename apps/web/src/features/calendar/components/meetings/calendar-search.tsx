import { CalendarDays, Layers, X } from 'lucide-react';
import { useId, useState } from 'react';
import { ui, type MeetingItem, type MeetingSummary, type UserRef } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useUsersSearch } from '../../../../shared/api/users-list.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { useDebouncedValue } from '../../../../shared/lib/use-debounced-value.js';
import { EntityPickerOption } from '../../../../shared/ui/entity-picker-popover.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import type { ListSearchAssist } from '../../../../shared/views/list-toolbar.js';
import type { ListToolbarState } from '../../../../shared/views/use-list-toolbar.js';
import { formatBookingBarPeriod } from '../../lib/booking-timeline.js';
import {
  DEFAULT_LAYERS,
  meetingKey,
  openMeeting,
  type CalendarControls,
  type Layer,
} from '../../lib/meeting-calendar.js';

const t = ui.calendar.meetings;

function LayerOptions({ calendar, layers }: { calendar: CalendarControls; layers: Layer[] }) {
  return (
    <fieldset className="flex flex-col gap-0.5 p-2 pt-1">
      <legend className="px-2 pt-3 text-label font-semibold">{t.showLayers}</legend>
      {layers.map((layer) => (
        <label
          key={layer}
          className="flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-accent"
        >
          <Checkbox
            checked={calendar.layers[layer]}
            aria-label={t[layer]}
            onCheckedChange={() => calendar.toggle(layer)}
          />
          {t[layer]}
        </label>
      ))}
    </fieldset>
  );
}

/** Группы в одной строке: название фильтрует календарь, выбор человека накладывает его занятость. */
export function useCalendarSearch({
  calendar,
  toolbar,
  layers,
  items,
  ready,
  canRead,
  userId,
}: {
  calendar: CalendarControls;
  toolbar: ListToolbarState;
  layers: Layer[];
  items: MeetingItem[];
  ready: boolean;
  canRead: boolean;
  userId: string;
}): ListSearchAssist {
  const listId = useId();
  const [panel, setPanel] = useState<'layers' | 'results' | null>(null);
  const [active, setActive] = useState(-1);
  const text = toolbar.query.trim();
  const query = useDebouncedValue(text, 230, { immediateWhenEmpty: true });
  const enabled = canRead && !!query && panel === 'results';
  const people = useUsersSearch(query, { enabled });
  const staff =
    enabled && text === query && !people.isPlaceholderData
      ? (people.data?.items.filter((u) => u.id !== userId && u.status === 'active') ?? [])
      : [];
  const meetings = ready
    ? items
        .filter((m): m is MeetingSummary => !m.opaqueBusy && !m.id.startsWith('temp-'))
        .slice(0, 5)
    : [];
  const entries = [...meetings, ...staff];
  const busy = !ready || query !== text || (enabled && people.isFetching);
  const colleague = calendar.colleague;
  const close = () => {
    setPanel(null);
    setActive(-1);
  };
  const choose = (entry: MeetingSummary | UserRef) => {
    close();
    toolbar.setQuery('');
    if ('occurrenceStart' in entry) openMeeting(entry);
    else
      calendar.selectColleague({
        id: entry.id,
        displayName: entry.displayName,
        avatarUrl: entry.avatarUrl,
      });
  };
  const rowProps = (i: number) => ({
    id: `${listId}-${i}`,
    selected: active === i,
    onSelect: () => choose(entries[i]!),
    onPointerMove: () => setActive(i),
    onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
  });
  const showingLayers = panel === 'layers';
  const customized = layers.some((k) => calendar.layers[k] !== DEFAULT_LAYERS[k]);
  return {
    open: !!panel,
    showingOptions: panel === 'results',
    listId,
    activeId: panel === 'results' && entries[active] ? `${listId}-${active}` : undefined,
    onOpenChange: (open) => {
      setPanel(open ? 'results' : null);
      setActive(-1);
    },
    onKeyDown: (event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Backspace' && !text && colleague) calendar.selectColleague(null);
      if (event.key === 'Escape' || event.key === 'Tab') close();
      if (event.key === 'Enter' && panel === 'results') {
        event.preventDefault();
        const entry = entries[active];
        if (entry) choose(entry);
        else close();
      }
      if (!text || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      setPanel('results');
      if (!entries.length) return;
      const next =
        event.key === 'ArrowDown'
          ? (active + 1) % entries.length
          : active <= 0
            ? entries.length - 1
            : active - 1;
      setActive(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
    },
    prefix: colleague ? (
      <button
        type="button"
        aria-label={t.clearColleague(colleague.displayName)}
        title={t.clearColleague(colleague.displayName)}
        className="flex h-6 min-w-0 items-center gap-1 rounded-md bg-accent px-1 text-label"
        onClick={() => {
          calendar.selectColleague(null);
          close();
        }}
      >
        <PersonAvatar
          decorative
          name={colleague.displayName}
          avatarUrl={colleague.avatarUrl}
          className="size-4 shrink-0"
        />
        <span className="hidden max-w-40 truncate @min-[360px]/search:inline">
          {withoutPatronymic(colleague.displayName)}
        </span>
        <X className="size-3 shrink-0" />
      </button>
    ) : null,
    suffix: (
      <button
        type="button"
        aria-label={t.layers}
        title={t.showLayers}
        aria-expanded={showingLayers}
        aria-haspopup="dialog"
        className={cn(
          'flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-label text-muted-foreground hover:bg-accent hover:text-foreground',
          customized && 'text-primary',
          showingLayers && 'bg-accent text-foreground',
        )}
        onClick={() => {
          setActive(-1);
          setPanel(showingLayers ? null : 'layers');
        }}
      >
        <Layers className="size-[0.8rem]" />
        <span className="hidden @min-[420px]/search:inline">{t.layers}</span>
      </button>
    ),
    panel: showingLayers ? (
      <LayerOptions calendar={calendar} layers={layers} />
    ) : (
      <div
        id={listId}
        role="listbox"
        aria-label={t.search}
        aria-busy={busy}
        className="flex max-h-[18rem] flex-col gap-0.5 overflow-y-auto p-1.5"
      >
        {meetings.length ? <NodeLabel label={t.meetings} className="px-2 py-1" /> : null}
        {meetings.map((meeting, i) => (
          <EntityPickerOption key={meetingKey(meeting)} {...rowProps(i)}>
            <CalendarDays className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="break-words font-medium">{meeting.title}</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {formatBookingBarPeriod(meeting.startsAt, meeting.endsAt).full}
              </span>
            </span>
          </EntityPickerOption>
        ))}
        {staff.length ? <NodeLabel label={t.staff} className="px-2 py-1" /> : null}
        {staff.map((user, i) => (
          <EntityPickerOption key={user.id} {...rowProps(meetings.length + i)}>
            <PersonAvatar
              name={user.displayName}
              avatarUrl={user.avatarUrl}
              decorative
              className="size-6 shrink-0"
            />
            <span className="flex min-w-0 flex-1 flex-col break-words">
              <span className="font-medium">{user.displayName}</span>
              {user.positionName ? (
                <span className="text-xs text-muted-foreground">{user.positionName}</span>
              ) : null}
            </span>
            <span className="text-right text-xs text-muted-foreground">{t.showBusy}</span>
          </EntityPickerOption>
        ))}
        {!entries.length ? (
          <span role="status" className="p-2 text-sm text-muted-foreground">
            {busy ? t.searching : people.isError ? t.loadError : t.emptyResults}
          </span>
        ) : null}
      </div>
    ),
  };
}
