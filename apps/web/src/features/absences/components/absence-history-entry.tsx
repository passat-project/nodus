import { ArrowRight, Check, Pencil, Plus, Trash2, X, type LucideIcon } from 'lucide-react';
import {
  ui,
  type AbsenceHistoryAction,
  type AbsenceHistoryEntry,
  type AbsenceHistorySnapshot,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';

const ACTION_VIEW: Record<
  AbsenceHistoryAction,
  { icon: LucideIcon; tone: 'success' | 'info' | 'danger' }
> = {
  create: { icon: Plus, tone: 'success' },
  update: { icon: Pencil, tone: 'info' },
  delete: { icon: Trash2, tone: 'danger' },
  approve: { icon: Check, tone: 'success' },
  reject: { icon: X, tone: 'danger' },
};

interface DiffRow {
  label: string;
  from: string | null;
  to: string;
}

const timeText = (snapshot: AbsenceHistorySnapshot): string =>
  snapshot.startTime && snapshot.endTime
    ? `${snapshot.startTime}–${snapshot.endTime}`
    : ui.absences.timeAllDay;

const periodText = (snapshot: AbsenceHistorySnapshot, today: string): string =>
  formatAbsencePeriod(snapshot.startDate, snapshot.endDate, today);

const statusText = (snapshot: AbsenceHistorySnapshot): string => {
  if (snapshot.status === 'planned') return ui.absences.planned;
  if (snapshot.status === 'rejected') return ui.absences.rejected;
  return ui.absences.confirmed;
};

/** Что именно изменилось: пары «было → стало» только по тронутым полям. */
function diffRows(entry: AbsenceHistoryEntry, today: string): DiffRow[] {
  const { before, after } = entry;
  if (entry.action === 'update' && before && after) {
    const rows: DiffRow[] = [];
    if (before.type !== after.type) {
      rows.push({
        label: ui.absences.fieldType,
        from: ui.absences.types[before.type],
        to: ui.absences.types[after.type],
      });
    }
    if (before.startDate !== after.startDate || before.endDate !== after.endDate) {
      rows.push({
        label: ui.absences.fieldPeriod,
        from: periodText(before, today),
        to: periodText(after, today),
      });
    }
    if (before.startTime !== after.startTime || before.endTime !== after.endTime) {
      rows.push({
        label: ui.absences.fieldTime,
        from: timeText(before),
        to: timeText(after),
      });
    }
    if (before.status !== after.status) {
      rows.push({
        label: ui.absences.fieldStatus,
        from: statusText(before),
        to: statusText(after),
      });
    }
    return rows;
  }
  const snapshot = after ?? before;
  if (!snapshot) return [];
  const parts = [periodText(snapshot, today)];
  if (snapshot.startTime && snapshot.endTime) parts.push(timeText(snapshot));
  parts.push(statusText(snapshot));
  const rows: DiffRow[] = [{ label: ui.absences.fieldPeriod, from: null, to: parts.join(' · ') }];
  // При отклонении показываем причину отказа прямо в журнале истории (#1485).
  if (snapshot.decisionComment) {
    rows.push({
      label: ui.absences.rejectionReasonLabel,
      from: null,
      to: snapshot.decisionComment,
    });
  }
  return rows;
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/**
 * Строка истории (#1097): слева время и плитка действия (создано / изменено /
 * удалено), справа сотрудник с причиной, пары «было → стало» и автор
 * изменения. Удалённая запись показана приглушённо — её уже нет в графике.
 */
export function AbsenceHistoryEntryRow({
  entry,
  today,
}: {
  entry: AbsenceHistoryEntry;
  today: string;
}) {
  const view = ACTION_VIEW[entry.action];
  const ActionIcon = view.icon;
  const snapshot = entry.after ?? entry.before;
  const TypeIcon = snapshot ? ABSENCE_ICONS[snapshot.type] : null;
  const rows = diffRows(entry, today);
  const employee = entry.employee ? withoutPatronymic(entry.employee.displayName) : '—';
  const actor = entry.actor
    ? withoutPatronymic(entry.actor.displayName)
    : ui.absences.historySystem;
  return (
    <li className="grid grid-cols-[2.75rem_2rem_minmax(0,1fr)] items-start gap-x-3 px-5 py-2.5 transition-colors hover:bg-accent/30">
      <span className="pt-1.5 font-mono text-label-sm text-muted-foreground tabular-nums">
        {time(entry.createdAt)}
      </span>
      <span
        className={cn(
          'flex size-8 items-center justify-center rounded-lg border',
          stageTone[view.tone].chip,
        )}
      >
        <ActionIcon className="size-4" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {entry.employee ? (
            <PersonAvatar
              name={entry.employee.displayName}
              avatarUrl={entry.employee.avatarUrl}
              decorative
              title=""
              className="size-5 shrink-0"
            />
          ) : null}
          <span
            className={cn(
              'min-w-0 truncate text-sm font-medium',
              entry.action === 'delete' && 'text-muted-foreground',
            )}
          >
            {employee}
          </span>
          <UserDeactivatedBadge user={entry.employee} />
          {snapshot && TypeIcon ? (
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-label-sm',
                absenceTone(snapshot.type).chip,
              )}
            >
              <TypeIcon className="size-3" strokeWidth={1.75} aria-hidden />
              {ui.absences.types[snapshot.type]}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 flex-col items-end leading-tight">
            <span className={cn('text-xs font-medium', stageTone[view.tone].glyph)}>
              {ui.absences.historyDone[entry.action]}
            </span>
            <span
              className="max-w-48 truncate text-label-sm text-muted-foreground"
              title={`${ui.absences.historyBy[entry.action]}: ${actor}`}
            >
              {ui.absences.historyBy[entry.action]} · {actor}
            </span>
          </span>
        </div>
        {rows.length > 0 || entry.otherChanges.length > 0 ? (
          <div className="flex flex-col gap-1">
            {rows.map((row) => (
              <div
                key={row.label}
                className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-2 text-xs"
              >
                <span className="text-muted-foreground">{row.label}</span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {row.from ? (
                    <>
                      <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                        {row.from}
                      </span>
                      <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="sr-only"> → </span>
                    </>
                  ) : null}
                  <span
                    className={cn(
                      'text-foreground tabular-nums',
                      entry.action === 'delete' && 'text-muted-foreground line-through',
                    )}
                  >
                    {row.to}
                  </span>
                </span>
              </div>
            ))}
            {entry.otherChanges.map((change) => (
              <span key={change} className="text-xs text-muted-foreground">
                {change === 'comment'
                  ? ui.absences.historyCommentChanged
                  : ui.absences.historySubstituteChanged}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </li>
  );
}
