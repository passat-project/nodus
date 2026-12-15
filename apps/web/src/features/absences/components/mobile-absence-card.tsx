import { ABSENCE_TYPES, ui, type Absence, type UserListItem } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { formatDate } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

export interface MobileAbsenceEntry {
  user: UserListItem;
  absence: Absence;
}

/** Карточка одного отсутствия в мобильном списке (#1283). */
export function MobileAbsenceCard({
  entry,
  onOpenAbsence,
  onOpenEmployee,
}: {
  entry: MobileAbsenceEntry;
  onOpenAbsence: (absenceId: string) => void;
  onOpenEmployee: (userId: string) => void;
}) {
  const { user, absence } = entry;
  const Icon = ABSENCE_ICONS[absence.type];
  const tone = absenceTone(absence.type);
  const typeLabel = ui.absences.types[absence.type] ?? ABSENCE_TYPES[absence.type].tone;
  const sameDay = !absence.endDate || absence.startDate === absence.endDate;
  const rangeText = sameDay
    ? formatDate(absence.startDate)
    : `${formatDate(absence.startDate)} — ${formatDate(absence.endDate ?? absence.startDate)}`;
  const timeRange =
    absence.startTime && absence.endTime ? `, ${absence.startTime}–${absence.endTime}` : '';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpenAbsence(absence.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenAbsence(absence.id);
        }
      }}
      className="flex w-full cursor-pointer flex-col gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenEmployee(user.id);
          }}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <PersonAvatar
            name={user.displayName}
            avatarUrl={user.avatarUrl}
            className="size-8 shrink-0"
          />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-foreground">{user.displayName}</span>
            {user.positionName ? (
              <span className="truncate text-xs text-muted-foreground">{user.positionName}</span>
            ) : null}
          </span>
        </button>

        <NodeChip className={cn('shrink-0 border', tone.chip)}>
          <Icon className="size-3" strokeWidth={1.75} />
          <span>{typeLabel}</span>
        </NodeChip>
      </div>

      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">
          {rangeText}
          {timeRange}
        </span>
        {absence.substitute ? (
          <span className="min-w-0 truncate">
            {ui.absences.substitute(absence.substitute.displayName)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
