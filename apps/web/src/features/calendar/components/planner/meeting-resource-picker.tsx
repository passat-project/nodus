import { Check, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  getLayoutFallbackQuery,
  ui,
  type CreateMeetingBody,
  type Meeting,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { useResourceBookings } from '../../../../shared/calendar/calendar-api.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
} from '../../../../shared/ui/entity-picker-popover.js';
import { bookingAllowed, busySlots } from '../../lib/meeting-draft.js';
import { resourceIconOf } from '../../lib/resource-visual.js';

const t = ui.calendar.meetings;

/**
 * Выбор ресурсов в одном окне постоянного размера: слева типы, справа ресурсы выбранного типа.
 * Каталог из десятков типов не превращается в длинную ленту, а поиск идёт сразу по всем.
 */
export function MeetingResourcePicker({
  resources,
  types,
  draft,
  meeting,
  toggle,
  children,
}: {
  resources: Resource[];
  types: ResourceType[];
  draft: CreateMeetingBody;
  meeting?: Meeting;
  toggle: (resource: Resource, type: ResourceType) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [typeId, setTypeId] = useState<string | null>(null);
  const valid = Date.parse(draft.startsAt) < Date.parse(draft.endsAt);
  const bookings = useResourceBookings(
    { from: draft.startsAt, to: draft.endsAt },
    { enabled: open && valid },
  );
  const picked = new Set(draft.resources.map((r) => r.resourceId));
  const linked = new Set(draft.resources.map((r) => r.linkedResourceId));
  const exclude = new Set<string>();
  for (const previous of meeting?.resources ?? []) {
    if (previous.bookingId) exclude.add(previous.bookingId);
    if (previous.linkedChildBooking) exclude.add(previous.linkedChildBooking.id);
  }
  const used = busySlots(bookings.data ?? [], exclude);
  const known = valid && !!bookings.data && !bookings.isPlaceholderData && !bookings.isError;
  const trimmed = search.trim();
  const bookableTypes = types.filter((type) => type.viewer.canBook && !type.archivedAt);
  // Фильтрация сгруппированных ресурсов; при пустом общем результате повторяем в переключённой раскладке.
  const buildGroups = (needle: string) =>
    bookableTypes
      .map((type) => ({
        type,
        items: resources.filter(
          (r) =>
            r.typeId === type.id &&
            bookingAllowed(r, types) &&
            !linked.has(r.id) &&
            (!needle ||
              `${type.name} ${r.name} ${r.subtitle ?? ''}`.toLowerCase().includes(needle)),
        ),
      }))
      .filter(({ items }) => items.length)
      .sort(
        (a, b) => Number(b.type.code === 'meeting_rooms') - Number(a.type.code === 'meeting_rooms'),
      );
  let groups = buildGroups(trimmed.toLowerCase());
  if (trimmed && groups.length === 0) {
    const fallback = getLayoutFallbackQuery(trimmed);
    if (fallback) groups = buildGroups(fallback.toLowerCase());
  }
  const active = groups.find(({ type }) => type.id === typeId) ?? groups[0];
  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setSearch('');
      }}
      triggerAriaLabel={t.addResource}
      searchValue={search}
      onSearchChange={setSearch}
      searchPlaceholder={t.searchResource}
      isEmpty={!active}
      emptyText={t.noResources}
      trigger={children}
    >
      {active ? (
        <div className="flex min-h-0 flex-1 gap-1.5" data-resource-picker>
          <div
            role="group"
            aria-label={t.resourceTypes}
            className="flex w-[42%] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/60 pr-1.5"
            data-no-scrollbar
          >
            {groups.map(({ type }) => {
              const Icon = resourceIconOf(type.icon);
              const count = resources.filter(
                (r) => r.typeId === type.id && picked.has(r.id),
              ).length;
              const current = type.id === active.type.id;
              return (
                <EntityPickerOption
                  key={type.id}
                  selected={current}
                  className={cn(current && 'bg-accent text-foreground')}
                  onSelect={() => setTypeId(type.id)}
                >
                  <Icon className="size-[0.8rem] shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 break-words">{type.name}</span>
                  {count ? <CountBadge count={count} tone="primary" size="xs" /> : null}
                  <ChevronRight className="size-[0.8rem] shrink-0 text-muted-foreground" />
                </EntityPickerOption>
              );
            })}
          </div>
          <div
            role="group"
            aria-label={active.type.name}
            className="flex min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto"
            data-no-scrollbar
          >
            {active.items.map((resource) => {
              const on = picked.has(resource.id);
              const free = (used.get(resource.id)?.size ?? 0) < resource.quantity;
              return (
                <EntityPickerOption
                  key={resource.id}
                  selected={on}
                  onSelect={() => toggle(resource, active.type)}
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
                        'shrink-0 text-xs font-medium',
                        free ? 'text-success' : 'text-danger',
                      )}
                    >
                      {free ? t.resourceFree : t.resourceBusy}
                    </span>
                  ) : null}
                  {on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
                </EntityPickerOption>
              );
            })}
          </div>
        </div>
      ) : null}
    </EntityPickerPopover>
  );
}
