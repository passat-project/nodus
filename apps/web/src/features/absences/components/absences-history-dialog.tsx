import { X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type AbsenceHistoryEntry, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { localDay } from '../../../shared/absences/absence-status-store.js';
import { useAbsenceHistory } from '../api/absences-api.js';

const FIELD =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm transition-colors hover:bg-accent/40';

const ACTION_LABEL: Record<AbsenceHistoryEntry['action'], string> = {
  create: ui.absences.historyCreated,
  update: ui.absences.historyUpdated,
  delete: ui.absences.historyDeleted,
  other: ui.absences.historyOther,
};

const FIELD_LABEL: Record<string, string> = {
  type: ui.absences.fieldType,
  status: ui.absences.fieldStatus,
  startDate: ui.absences.fieldFrom,
  endDate: ui.absences.fieldTo,
  startTime: ui.absences.fieldTime,
  endTime: ui.absences.fieldTime,
  comment: ui.absences.fieldComment,
  substituteId: ui.absences.fieldSubstitute,
  vacationAdjust: ui.absences.fieldStatus,
};

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * История изменений отсутствий (#1097) — правая панель окна-сплита по канону
 * `SidePanel` (как панель беседы и настройки в канвасе процессов): колонка-
 * сиблинг графика, border-l, шапка h-14 с крестиком, прокрутка внутри. График
 * при этом сужается, а не перекрывается.
 */
export function AbsencesHistoryDialog({
  open,
  users,
  today,
  onClose,
}: {
  open: boolean;
  users: readonly UserListItem[];
  today: string;
  onClose: () => void;
}) {
  const [userId, setUserId] = useState<string | null>(null);
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const history = useAbsenceHistory(from, to, userId);
  const person = userId ? (users.find((user) => user.id === userId) ?? null) : null;
  const items = useMemo(() => history.data ?? [], [history.data]);
  const groups = useMemo(() => {
    const map = new Map<string, AbsenceHistoryEntry[]>();
    for (const item of items) {
      const key = item.createdAt.slice(0, 10);
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return [...map.entries()];
  }, [items]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[80vh] w-full max-w-3xl flex-col gap-0 p-0">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-5">
          <DialogTitle className="min-w-0 flex-1 truncate text-base font-semibold">
            {ui.absences.historyTitle}
          </DialogTitle>
          <Button size="icon-sm" variant="ghost" aria-label={ui.common.close} onClick={onClose}>
            <X className="size-4" />
          </Button>
        </header>
        <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-border px-5 py-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.absences.fieldEmployee}
            </span>
            <PeoplePicker
              selectedIds={userId ? [userId] : []}
              ariaLabel={ui.absences.fieldEmployee}
              onToggle={(id) => setUserId(id === userId ? null : id)}
            >
              <Button variant="outline" className={cn(FIELD, 'justify-start font-normal')}>
                <span className={cn('min-w-0 flex-1 truncate', !person && 'text-muted-foreground')}>
                  {person ? withoutPatronymic(person.displayName) : ui.absences.historyAllEmployees}
                </span>
              </Button>
            </PeoplePicker>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.absences.fieldPeriod}
            </span>
            <div className="flex items-center gap-1.5">
              <DateTimePicker
                value={new Date(`${from}T00:00:00`)}
                onChange={(date) => date && setFrom(localDay(date))}
                ariaLabel={ui.absences.fieldFrom}
                withTime={false}
              >
                <Button variant="outline" className={cn(FIELD, 'justify-start font-normal')}>
                  <span className="truncate tabular-nums">
                    {from.split('-').reverse().join('.')}
                  </span>
                </Button>
              </DateTimePicker>
              <span className="text-muted-foreground">–</span>
              <DateTimePicker
                value={new Date(`${to}T00:00:00`)}
                onChange={(date) => date && setTo(localDay(date))}
                ariaLabel={ui.absences.fieldTo}
                withTime={false}
              >
                <Button variant="outline" className={cn(FIELD, 'justify-start font-normal')}>
                  <span className="truncate tabular-nums">{to.split('-').reverse().join('.')}</span>
                </Button>
              </DateTimePicker>
            </div>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {history.isLoading ? (
            <p className="text-xs text-muted-foreground">{ui.absences.historyLoading}</p>
          ) : items.length === 0 ? (
            <p className="text-xs text-muted-foreground">{ui.absences.historyEmpty}</p>
          ) : (
            groups.map(([key, entries]) => (
              <section key={key} className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">{day(key)}</h3>
                <ul className="flex flex-col">
                  {entries.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex gap-2 border-b border-border py-2 text-xs last:border-b-0"
                    >
                      <span className="w-10 shrink-0 font-mono text-muted-foreground tabular-nums">
                        {time(entry.createdAt)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-foreground">
                          {entry.actor
                            ? withoutPatronymic(entry.actor.displayName)
                            : ui.absences.historySystem}
                          {' · '}
                          {ACTION_LABEL[entry.action]}
                        </span>
                        {entry.fields.length > 0 ? (
                          <span className="block truncate text-muted-foreground">
                            {entry.fields.map((field) => FIELD_LABEL[field] ?? field).join(', ')}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
