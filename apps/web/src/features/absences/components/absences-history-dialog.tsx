import { History } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  ui,
  type AbsenceHistoryAction,
  type AbsenceHistoryEntry,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { localDay } from '../../../shared/absences/absence-status-store.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { useAbsenceHistory } from '../api/absences-api.js';
import { AbsenceHistoryEntryRow } from './absence-history-entry.js';

const FIELD = 'h-8 min-w-0 justify-start gap-2 px-2.5 text-sm font-normal tabular-nums';
const LIMIT = 300;

const ACTIONS: readonly { value: 'all' | AbsenceHistoryAction; label: string }[] = [
  { value: 'all', label: ui.absences.historyActionAll },
  { value: 'create', label: ui.absences.historyActionCreate },
  { value: 'update', label: ui.absences.historyActionUpdate },
  { value: 'delete', label: ui.absences.historyActionDelete },
];

const ruDate = (day: string) => day.split('-').reverse().join('.');
const dayTitle = (key: string) =>
  new Date(`${key}T12:00:00`).toLocaleDateString('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

function FilterBlock({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/**
 * История изменений отсутствий (#1097) — центральное окно: заголовок с
 * пояснением, строка фильтров (сотрудник, период, действие), список по дням
 * с липкими датами и счётчик внизу. Широкое, чтобы читалось без прокрутки в
 * стороны; прокручивается только список.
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
  const [action, setAction] = useState<'all' | AbsenceHistoryAction>('all');
  const history = useAbsenceHistory(from, to, userId, action === 'all' ? null : action, open);
  const person = userId ? (users.find((user) => user.id === userId) ?? null) : null;
  const items = useMemo(() => history.data ?? [], [history.data]);
  const groups = useMemo(() => {
    const map = new Map<string, AbsenceHistoryEntry[]>();
    for (const item of items) {
      const key = localDay(new Date(item.createdAt));
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return [...map.entries()];
  }, [items]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[min(82dvh,760px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(980px,calc(100%-2rem))]">
        <div className="shrink-0 border-b border-border py-4 pr-14 pl-5">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <History className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            {ui.absences.historyTitle}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-xs text-muted-foreground">
            {ui.absences.historySubtitle}
          </DialogDescription>
        </div>
        <div className="flex shrink-0 items-end gap-4 border-b border-border px-5 py-3">
          <FilterBlock label={ui.absences.fieldEmployee} className="min-w-40 flex-1">
            <PeoplePicker
              selectedIds={userId ? [userId] : []}
              ariaLabel={ui.absences.fieldEmployee}
              onToggle={(id) => setUserId(id === userId ? null : id)}
            >
              <Button variant="outline" className={cn(FIELD, 'w-full')}>
                {person ? (
                  <PersonAvatar
                    name={person.displayName}
                    avatarUrl={person.avatarUrl}
                    decorative
                    title=""
                    className="size-4 shrink-0"
                  />
                ) : null}
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate text-left',
                    !person && 'text-muted-foreground',
                  )}
                >
                  {person ? withoutPatronymic(person.displayName) : ui.absences.historyAllEmployees}
                </span>
              </Button>
            </PeoplePicker>
          </FilterBlock>
          <FilterBlock label={ui.absences.fieldPeriod} className="shrink-0">
            <div className="flex items-center gap-1.5">
              <DateTimePicker
                value={new Date(`${from}T00:00:00`)}
                onChange={(date) => {
                  if (!date) return;
                  const next = localDay(date);
                  setFrom(next);
                  if (next > to) setTo(next);
                }}
                ariaLabel={ui.absences.fieldFrom}
                withTime={false}
              >
                <Button variant="outline" className={cn(FIELD, 'w-28')}>
                  {ruDate(from)}
                </Button>
              </DateTimePicker>
              <span className="text-muted-foreground">–</span>
              <DateTimePicker
                value={new Date(`${to}T00:00:00`)}
                onChange={(date) => {
                  if (!date) return;
                  const next = localDay(date);
                  setTo(next);
                  if (next < from) setFrom(next);
                }}
                ariaLabel={ui.absences.fieldTo}
                withTime={false}
              >
                <Button variant="outline" className={cn(FIELD, 'w-28')}>
                  {ruDate(to)}
                </Button>
              </DateTimePicker>
            </div>
          </FilterBlock>
          <FilterBlock label={ui.absences.historyFilterAction} className="shrink-0">
            <SegmentedControl
              value={action}
              options={ACTIONS}
              onChange={setAction}
              ariaLabel={ui.absences.historyFilterAction}
              layout="grid"
            />
          </FilterBlock>
        </div>
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {history.isError ? (
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">
              {ui.absences.historyError}
            </p>
          ) : history.isLoading ? (
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">
              {ui.absences.historyLoading}
            </p>
          ) : items.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 px-5 text-center">
              <History
                className="mb-1 size-6 text-muted-foreground/60"
                strokeWidth={1.5}
                aria-hidden
              />
              <p className="text-sm font-medium">{ui.absences.historyEmpty}</p>
              <p className="text-xs text-muted-foreground">{ui.absences.historyEmptyHint}</p>
            </div>
          ) : (
            groups.map(([key, entries]) => (
              <section key={key}>
                <h3 className="sticky top-0 z-10 border-b border-border bg-card px-5 py-1.5 text-xs font-medium text-muted-foreground first-letter:uppercase">
                  {dayTitle(key)}
                </h3>
                <ul className="divide-y divide-border">
                  {entries.map((entry) => (
                    <AbsenceHistoryEntryRow key={entry.id} entry={entry} today={today} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="flex h-10 shrink-0 items-center justify-between border-t border-border px-5 text-xs text-muted-foreground">
          <span>{ui.absences.historyCount(items.length)}</span>
          {items.length >= LIMIT ? <span>{ui.absences.historyLimit}</span> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
