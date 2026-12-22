import type { ReactNode } from 'react';
import type { UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../absences/absence-badge.js';
import { PersonAvatar } from './person-avatar.js';
import { isDeactivatedUser, UserDeactivatedBadge } from './user-deactivated-badge.js';

/** Моно-стиль текстовых ячеек таблиц (даты, номера): единая константа
 *  (аудит #45 — 4 копии в реестрах полей). */
export const monoCell = 'font-mono text-label-sm text-muted-foreground tabular-nums';

/** Ячейка «человек» таблиц/реестров: аватар + имя либо «Не задано»
 *  (аудит #45 — 5 дословных копий personCell в реестрах полей). Фото берётся
 *  из `UserRef.avatarUrl` (#726), бейдж «Уволен» — из `UserRef.status` (#1686). */
export function PersonCell({ user }: { user: UserRef | string | null | undefined }): ReactNode {
  const name = typeof user === 'string' ? user : user?.displayName;
  if (!name) return <span className="text-xs text-muted-foreground">{ui.common.notSet}</span>;
  const deactivated = typeof user !== 'string' && isDeactivatedUser(user);
  return (
    <>
      <PersonAvatar
        name={name}
        avatarUrl={typeof user === 'string' ? null : user?.avatarUrl}
        decorative
        className={cn('size-6 shrink-0', deactivated && 'opacity-60')}
      />
      <span className={cn('truncate', deactivated && 'text-muted-foreground')}>{name}</span>
      {typeof user === 'string' ? null : (
        <>
          <UserDeactivatedBadge user={user} />
          {/* Человека сегодня нет на месте — значок причины у имени (#1097);
              строка-имя без id (исторические снапшоты) остаётся без значка. */}
          <AbsenceBadge userId={user?.id} />
        </>
      )}
    </>
  );
}
