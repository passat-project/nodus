import { useMemo, useState } from 'react';
import { ui, type AbsenceHistoryEntry, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { localDay } from '../../../shared/absences/absence-status-store.js';
import { useAbsenceHistory } from '../api/absences-api.js';

const FIELD =
  'flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm font-normal transition-colors hover:bg-accent/40';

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
 * История изменений отсутствий (#1097) — центральное окно: широкое и высокое,
 * чтобы спокойно прочитать весь журнал; прокрутка только вертикальная внутри
 * списка, фильтры сверху. Крестик — штатный у DialogContent (свой не рисуем).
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
      <DialogContent className="flex h-[min(80vh,760px)] w-[min(1080px,94vw)] max-w-none flex-col gap-0 overflow-hidden p-0">
        <div className="flex h-14 shrink-0 items-center border-b border-border pr-12 pl-5">
          <DialogTitle className="min-w-0 truncate text-base font-semibold">
            {ui.absences.historyTitle}
          </DialogTitle>
        </div>
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] items-end gap-3 border-b border-border px-5 py-3">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.absences.fieldEmployee}
            </span>
            <PeoplePicker
              selectedIds={userId ? [userId] : []}
              ariaLabel={ui.absences.fieldEmployee}
              onToggle={(id) => setUserId(id === userId ? null : id)}
            >
              <Button variant="outline" className={cn(FIELD, 'justify-start')}>
                <span className={cn('min-w-0 flex-1 truncate', !person && 'text-muted-foreground')}>
                  {person ? withoutPatronymic(person.displayName) : ui.absences.historyAllEmployees}
                </span>
              </Button>
            </PeoplePicker>
          </label>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.absences.fieldPeriod}
            </span>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <DateTimePicker
                value={new Date(`${from}T00:00:00`)}
                onChange={(date) => date && setFrom(localDay(date))}
                ariaLabel={ui.absences.fieldFrom}
                withTime={false}
              >
                <Button variant="outline" className={cn(FIELD, 'justify-start')}>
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
                <Button variant="outline" className={cn(FIELD, 'justify-start')}>
                  <span className="truncate tabular-nums">{to.split('-').reverse().join('.')}</span>
                </Button>
              </DateTimePicker>
            </div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-4">
          {history.isLoading ? (
            <p className="text-xs text-muted-foreground">{ui.absences.historyLoading}</p>
          ) : items.length === 0 ? (
            <p className="text-xs text-muted-foreground">{ui.absences.historyEmpty}</p>
          ) : (
            <div className="flex flex-col gap-4">
              {groups.map(([key, entries]) => (
                <section key={key} className="flex flex-col gap-1">
                  <h3 className="text-xs font-medium text-muted-foreground">{day(key)}</h3>
                  <ul className="flex flex-col">
                    {entries.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex min-w-0 gap-3 border-b border-border py-2 text-xs last:border-b-0"
                      >
                        <span className="w-12 shrink-0 font-mono text-muted-foreground tabular-nums">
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
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
