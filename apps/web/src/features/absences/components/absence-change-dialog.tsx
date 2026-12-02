import { ui, type Absence } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';

/**
 * Подтверждение правки периода (#1097): полосу легко задеть мышью, а тихая
 * правка чужого отпуска — это изменённый приказ и никто не в курсе. Поэтому
 * перенос и растяжение сначала спрашивают: было → станет, чья запись.
 * Клавиатурные стрелки идут тем же путём — без исключений.
 */
export function AbsenceChangeDialog({
  absence,
  employeeName,
  next,
  today,
  onConfirm,
  onCancel,
}: {
  absence: Absence;
  employeeName: string;
  next: {
    startDate: string;
    endDate: string | null;
    startTime?: string | null;
    endTime?: string | null;
  };
  today: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const shortName = employeeName ? withoutPatronymic(employeeName) : ui.common.notSet;
  const hasTime = Boolean(absence.startTime && absence.endTime);
  const nextSingleDay = next.endDate !== null && next.startDate === next.endDate;
  const nextTime =
    next.startTime !== undefined || next.endTime !== undefined
      ? { startTime: next.startTime ?? null, endTime: next.endTime ?? null }
      : nextSingleDay
        ? absence
        : undefined;
  const clearsTime = hasTime && !nextSingleDay;
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md gap-0 p-0 sm:max-w-md" showCloseButton={false}>
        <DialogTitle className="px-5 pt-4 text-base font-semibold">
          {ui.absences.changeTitle}
        </DialogTitle>
        <div className="flex flex-col gap-2 px-5 py-4 text-sm">
          <p className="text-secondary-foreground">{ui.absences.changeEmployee(shortName)}</p>
          <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2">
            <span className="flex items-baseline gap-2">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">
                {ui.absences.changeFrom}
              </span>
              <span className="font-mono text-body-xs tabular-nums">
                {formatAbsencePeriod(absence.startDate, absence.endDate, today, absence)}
              </span>
            </span>
            <span className="flex items-baseline gap-2">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">
                {ui.absences.changeTo}
              </span>
              <span className="font-mono text-body-xs font-medium tabular-nums">
                {formatAbsencePeriod(next.startDate, next.endDate, today, nextTime)}
              </span>
            </span>
          </div>
          {clearsTime ? (
            <p className="text-xs text-warning">{ui.absences.changeTimeCleared}</p>
          ) : null}
          <DialogDescription className="text-xs text-muted-foreground">
            {ui.absences.changeHint}
          </DialogDescription>
        </div>
        <div className="flex h-12 shrink-0 items-center justify-end gap-2 px-5">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button size="sm" onClick={onConfirm}>
            {ui.absences.changeConfirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
