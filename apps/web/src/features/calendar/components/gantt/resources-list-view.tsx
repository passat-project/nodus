import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { ui, type ResourceBooking } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { TimelinePeriodPicker } from '../../../../shared/ui/timeline/timeline-period-picker.js';

/**
 * Вид «Список» (и дефолтный мобильный PWA-вид «Мои поездки») для бронирований ресурсов (#470).
 * Включает компактную полосу навигации периода с календарём `TimelinePeriodPicker`.
 */
export function ResourcesListView({
  bookings,
  anchor,
  periodText,
  pending,
  onPickDate,
  onShiftPeriod,
  onOpenBooking,
}: {
  bookings: readonly ResourceBooking[];
  anchor: string;
  periodText: string;
  pending: boolean;
  onPickDate: (date: string) => void;
  onShiftPeriod: (dir: -1 | 1) => void;
  onOpenBooking: (bookingId: string) => void;
}) {
  const t = ui.calendar.resources;
  const statuses = ui.calendar.bookingCard.statuses;
  const sorted = [...bookings].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-resources-list>
      <div className="flex h-10 shrink-0 items-center gap-1 border-y border-border px-4">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t.prevPeriod}
          onClick={() => onShiftPeriod(-1)}
        >
          <ChevronLeft />
        </Button>
        <div className="w-44">
          <TimelinePeriodPicker
            scale="week"
            anchor={anchor}
            label={periodText}
            onPick={onPickDate}
          />
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t.nextPeriod}
          onClick={() => onShiftPeriod(1)}
        >
          <ChevronRight />
        </Button>
      </div>

      {sorted.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-8">
          <Empty>
            <EmptyTitle>{t.listEmpty}</EmptyTitle>
          </Empty>
        </div>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3 pb-6"
          aria-busy={pending}
          inert={pending}
        >
          <div className="flex flex-col divide-y divide-border/60 rounded-xl border border-border bg-card">
            {sorted.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onOpenBooking(item.id)}
                className="flex w-full flex-col gap-1.5 px-4 py-3 text-left transition-colors hover:bg-accent/40 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    {item.detailsHidden ? (
                      <Lock className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : null}
                    <span className="truncate text-sm font-medium text-foreground">
                      {item.detailsHidden ? t.hiddenBarTitle : (item.title ?? item.resourceName)}
                    </span>
                    <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                      {item.resourceName}
                    </span>
                  </div>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {formatDateTimeShort(item.startsAt)}
                    {' — '}
                    {item.endsAt ? formatDateTimeShort(item.endsAt) : t.openEndedBadge}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <span className="flex items-center gap-1.5 text-xs text-secondary-foreground">
                    <PersonAvatar
                      name={item.holder.displayName}
                      avatarUrl={item.holder.avatarUrl}
                      className="size-5"
                    />
                    <span>{item.holder.displayName}</span>
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-xs font-medium',
                      item.status === 'confirmed'
                        ? 'bg-success/15 text-success'
                        : item.status === 'pending'
                          ? 'bg-warning/15 text-warning'
                          : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {statuses[item.status]}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
