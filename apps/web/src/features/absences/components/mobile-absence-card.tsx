import { ABSENCE_TYPES, ui, type Absence, type UserListItem } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';

export interface MobileAbsenceEntry {
  user: UserListItem;
  absence: Absence;
}

/** Карточка одного отсутствия в мобильном списке (#1283). */
export function MobileAbsenceCard({
  entry,
  today,
  onOpenAbsence,
  onOpenEmployee,
}: {
  entry: MobileAbsenceEntry;
  /** Текущая дата YYYY-MM-DD для форматирования периода без сдвига часового пояса. */
  today: string;
  onOpenAbsence: (absenceId: string) => void;
  onOpenEmployee: (userId: string) => void;
}) {
  const { user, absence } = entry;
  const Icon = ABSENCE_ICONS[absence.type];
  const tone = absenceTone(absence.type);
  const typeLabel = ui.absences.types[absence.type] ?? ABSENCE_TYPES[absence.type].tone;
  const periodText = formatAbsencePeriod(absence.startDate, absence.endDate, today, absence);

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
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  'truncate text-sm font-medium',
                  user.status === 'deactivated' ? 'text-muted-foreground' : 'text-foreground',
                )}
              >
                {user.displayName}
              </span>
              <UserDeactivatedBadge status={user.status} />
            </span>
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
        <span className="font-mono tabular-nums">{periodText}</span>
        {absence.substitute ? (
          <span className="min-w-0 truncate">
            {ui.absences.substitute(absence.substitute.displayName)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
