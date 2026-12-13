import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  ui,
  type CreateMeetingBody,
  type Meeting,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useResourceBookings } from '../../../../shared/calendar/calendar-api.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
} from '../../../../shared/ui/entity-picker-popover.js';
import { bookingAllowed, busySlots } from '../../lib/meeting-draft.js';
import { resourceIconOf } from '../../lib/resource-visual.js';

const t = ui.calendar.meetings;

export function MeetingResourcePicker({
  resources,
  types,
  draft,
  meeting,
  add,
}: {
  resources: Resource[];
  types: ResourceType[];
  draft: CreateMeetingBody;
  meeting?: Meeting;
  add: (resource: Resource, type: ResourceType) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string[]>([]);
  const valid = draft.startsAt < draft.endsAt;
  const bookings = useResourceBookings(
    { from: draft.startsAt, to: draft.endsAt },
    { enabled: open && valid },
  );
  const selected = new Set(draft.resources.flatMap((r) => [r.resourceId, r.linkedResourceId]));
  const exclude = new Set<string>();
  for (const previous of meeting?.resources ?? []) {
    if (previous.bookingId) exclude.add(previous.bookingId);
    if (previous.linkedChildBooking) exclude.add(previous.linkedChildBooking.id);
  }
  const used = busySlots(bookings.data ?? [], exclude);
  const known = valid && !!bookings.data && !bookings.isPlaceholderData && !bookings.isError;
  const query = search.toLowerCase().trim();
  const groups = types
    .filter((type) => type.viewer.canBook && !type.archivedAt)
    .map((type) => ({
      type,
      items: resources.filter(
        (r) =>
          r.typeId === type.id &&
          bookingAllowed(r, types) &&
          !selected.has(r.id) &&
          `${type.name} ${r.name} ${r.subtitle ?? ''}`.toLowerCase().includes(query),
      ),
    }))
    .filter(({ items }) => items.length)
    .sort(
      (a, b) => Number(b.type.code === 'meeting_rooms') - Number(a.type.code === 'meeting_rooms'),
    );
  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setSearch('');
      }}
      width="inline"
      triggerAriaLabel={t.addResource}
      searchValue={search}
      onSearchChange={setSearch}
      searchPlaceholder={t.searchResource}
      isEmpty={!groups.length}
      emptyText={t.noResources}
      trigger={
        <Button type="button" variant="ghost">
          <Plus data-icon="inline-start" />
          {t.addResource}
        </Button>
      }
    >
      {groups.map(({ type, items }) => {
        const rooms = type.code === 'meeting_rooms';
        const show = rooms || expanded.includes(type.id) || !!query;
        const Icon = resourceIconOf(type.icon);
        const Chevron = show ? ChevronDown : ChevronRight;
        const heading = (
          <>
            <Icon className="size-[0.8rem] shrink-0" />
            {type.name}
          </>
        );
        return (
          <div className="flex flex-col gap-0.5" key={type.id}>
            {rooms || query ? (
              <span className="flex min-h-6 items-center gap-2 px-2 text-label font-semibold text-muted-foreground">
                {heading}
              </span>
            ) : (
              <EntityPickerOption
                aria-expanded={show}
                className="text-label font-semibold"
                onSelect={() =>
                  setExpanded((prev) =>
                    show ? prev.filter((id) => id !== type.id) : [...prev, type.id],
                  )
                }
              >
                {heading}
                <Chevron className="ml-auto size-[0.8rem] shrink-0" />
              </EntityPickerOption>
            )}
            {show
              ? items.map((resource) => {
                  const free = (used.get(resource.id)?.size ?? 0) < resource.quantity;
                  return (
                    <EntityPickerOption
                      key={resource.id}
                      onSelect={() => {
                        add(resource, type);
                        setOpen(false);
                        setSearch('');
                      }}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
                        <span>{resource.name}</span>
                        {resource.subtitle ? (
                          <span className="text-xs text-muted-foreground">{resource.subtitle}</span>
                        ) : null}
                      </span>
                      {known ? (
                        <span
                          className={cn(
                            'text-xs font-medium',
                            free ? 'text-success' : 'text-danger',
                          )}
                        >
                          {free ? t.resourceFree : t.resourceBusy}
                        </span>
                      ) : null}
                    </EntityPickerOption>
                  );
                })
              : null}
          </div>
        );
      })}
    </EntityPickerPopover>
  );
}
