import { useState } from 'react';
import { ui, type ResourceBookingScope } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useMeetingMutation } from '../../api/meeting-mutations.js';
import { formatBookingBarPeriod } from '../../lib/booking-timeline.js';
import type { MeetingChange } from '../meetings/use-meeting-gesture.js';
import { ScopePicker } from './scope-picker.js';

export function MeetingChangeDialog({
  change: { item, interval },
  onClose,
}: {
  change: MeetingChange;
  onClose: () => void;
}) {
  const t = ui.calendar.meetings;
  const [scope, setScope] = useState<ResourceBookingScope>('this');
  const save = useMeetingMutation();
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="max-w-md sm:max-w-md"
        showCloseButton={false}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t.dragTitle}</DialogTitle>
        </DialogHeader>
        <p className="text-sm font-medium break-words">{item.title}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-lg bg-muted px-3 py-2 text-sm tabular-nums">
          <dt className="text-muted-foreground">{ui.calendar.bookingCard.dragFrom}</dt>
          <dd>{formatBookingBarPeriod(item.startsAt, item.endsAt).full}</dd>
          <dt className="text-muted-foreground">{ui.calendar.bookingCard.dragTo}</dt>
          <dd className="font-semibold">
            {formatBookingBarPeriod(interval.startsAt, interval.endsAt).full}
          </dd>
        </dl>
        {item.repeating ? <ScopePicker value={scope} onChange={setScope} /> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() =>
              save.mutate(
                {
                  kind: 'update',
                  id: item.id,
                  original: item,
                  body: { ...interval, occurrenceStart: item.occurrenceStart, scope },
                },
                { onSuccess: onClose },
              )
            }
          >
            {t.apply}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
