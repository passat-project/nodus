import { ui, type ResourceBooking } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { formatMinskDateTimeShort } from '../../lib/booking-timeline.js';

/**
 * Подтверждение переноса/изменения времени бронирования после drag/resize на Ганте (#470):
 * 1-в-1 повторяет `AbsenceChangeDialog` — полосу легко случайно задеть мышью, поэтому
 * сначала показываем «Было → Станет» и запрашиваем явное подтверждение.
 */
export function BookingChangeDialog({
  booking,
  nextStartsAt,
  nextEndsAt,
  pending = false,
  onConfirm,
  onCancel,
}: {
  booking: ResourceBooking;
  nextStartsAt: string;
  nextEndsAt: string;
  /** Идёт сохранение переноса — блокирует повторное нажатие кнопки подтверждения. */
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = ui.calendar.bookingCard;
  const heading = booking.detailsHidden
    ? booking.resourceName
    : booking.title
      ? `${booking.resourceName} · ${booking.title}`
      : booking.resourceName;

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md gap-0 p-0 sm:max-w-md" showCloseButton={false}>
        <DialogHeader className="px-5 pt-4 pb-0">
          <DialogTitle className="text-base font-semibold">{t.dragConfirmTitle}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-2.5 px-5 py-4 text-sm">
          <p className="font-medium text-foreground">{heading}</p>
          <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2">
            <span className="flex items-baseline gap-2">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">{t.dragFrom}</span>
              <span className="font-mono text-xs tabular-nums text-foreground">
                {formatMinskDateTimeShort(booking.startsAt)}
                {' — '}
                {booking.endsAt
                  ? formatMinskDateTimeShort(booking.endsAt)
                  : ui.calendar.resources.openEndedBadge}
              </span>
            </span>
            <span className="flex items-baseline gap-2">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">{t.dragTo}</span>
              <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                {formatMinskDateTimeShort(nextStartsAt)}
                {' — '}
                {formatMinskDateTimeShort(nextEndsAt)}
              </span>
            </span>
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            {t.dragHint}
          </DialogDescription>
        </div>

        <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 px-5 pt-0 pb-4">
          <Button
            type="button"
            variant="ghost"
            size="default"
            disabled={pending}
            onClick={onCancel}
          >
            {ui.common.cancel}
          </Button>
          <Button type="button" size="default" disabled={pending} onClick={onConfirm}>
            {t.dragConfirmApply}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
