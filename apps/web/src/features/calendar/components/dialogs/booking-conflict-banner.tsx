import { AlertTriangle, Clock } from 'lucide-react';
import {
  ui,
  type ResourceBookingConflict,
  type ResourceBookingSuggestedSlot,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { formatMinskDateTimeShort } from '../../lib/booking-timeline.js';

/** Плашка конфликта бронирования с датами, свободными окнами и кнопкой «Пропустить занятые» (#470). */
export function BookingConflictBanner({
  conflicts,
  suggestedSlots,
  canSkipSeries,
  isSubmitting = false,
  onPickSlot,
  onSkipAndSubmit,
}: {
  conflicts: readonly ResourceBookingConflict[];
  suggestedSlots: readonly ResourceBookingSuggestedSlot[];
  canSkipSeries: boolean;
  isSubmitting?: boolean;
  onPickSlot: (slot: ResourceBookingSuggestedSlot) => void;
  onSkipAndSubmit?: () => void;
}) {
  const t = ui.calendar.bookingDialog;
  return (
    <div
      role="alert"
      className="flex flex-col gap-2.5 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm"
    >
      <div className="flex items-center gap-2 font-medium text-danger">
        <AlertTriangle className="size-4 shrink-0" />
        <span>{t.conflictTitle}</span>
      </div>

      {conflicts.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs text-foreground">
          {conflicts.slice(0, 5).map((item) => (
            <li key={`${item.bookingId}-${item.startsAt}`} className="font-mono tabular-nums">
              {item.resourceName} · {formatMinskDateTimeShort(item.startsAt)}
              {item.endsAt
                ? ` – ${formatMinskDateTimeShort(item.endsAt)}`
                : ` (${ui.calendar.resources.openEndedBadge})`}
              {' · '}
              {item.detailsHidden
                ? `${ui.calendar.resources.hiddenBarTitle}${item.holderName ? ` · ${item.holderName}` : ''}`
                : (item.title ?? item.holderName ?? '')}
            </li>
          ))}
        </ul>
      ) : null}

      {suggestedSlots.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t.suggestedSlotsTitle}</span>
          <div className="flex flex-wrap gap-1.5">
            {suggestedSlots.slice(0, 4).map((slot) => (
              <Button
                key={`${slot.resourceId}-${slot.startsAt}`}
                type="button"
                variant="ghost"
                size="sm"
                className="border border-border bg-card font-mono text-xs tabular-nums"
                onClick={() => onPickSlot(slot)}
              >
                <Clock className="size-3.5" />
                <span>
                  {slot.resourceName} · {formatMinskDateTimeShort(slot.startsAt)}
                </span>
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {canSkipSeries && onSkipAndSubmit ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="default"
            disabled={isSubmitting}
            onClick={onSkipAndSubmit}
          >
            {t.conflictSkipButton}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
