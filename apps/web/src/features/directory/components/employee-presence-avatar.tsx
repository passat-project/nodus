import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useEmployeePresence } from '../api/presence.js';

/**
 * Аватар сотрудника в списке с точкой присутствия (#772):
 * зелёная точка (`bg-success`) — онлайн, янтарная (`bg-warning`) — отошёл;
 * для `offline` точка не рисуется, чтобы не зашумлять таблицу.
 */
export function EmployeePresenceAvatar({
  user,
}: {
  user: Pick<UserListItem, 'id' | 'displayName' | 'avatarUrl'>;
}) {
  const status = useEmployeePresence(user.id);
  const statusLabel = status === 'online' ? ui.common.online : ui.common.away;

  return (
    <span className="relative inline-flex shrink-0">
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        className="size-6 shrink-0"
      />
      {status !== 'offline' ? (
        <span
          data-presence={status}
          title={statusLabel}
          aria-label={statusLabel}
          className={cn(
            'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-[1.5px] ring-card',
            status === 'online' ? 'bg-success' : 'bg-warning',
          )}
        />
      ) : null}
    </span>
  );
}
