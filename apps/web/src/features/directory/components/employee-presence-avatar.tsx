import type { UserListItem, UserStatus } from '@nodus/contracts';

import { PresenceDot } from '../../../shared/socket/presence-dot.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useEmployeePresence } from '../api/presence.js';

/**
 * Аватар сотрудника (`size-6`) с компактной точкой присутствия `6 px` (#772, #1225):
 * используется в списке сотрудников и правой панели отдела («Структура»).
 * Уволенным и приглашённым точка онлайна не рисуется (#1873).
 */
export function EmployeePresenceAvatar({
  user,
}: {
  user: Pick<UserListItem, 'id' | 'displayName' | 'avatarUrl'> & { status?: UserStatus };
}) {
  const status = useEmployeePresence(user.id);
  const showPresence = user.status === undefined || user.status === 'active';

  return (
    <span className="relative inline-flex shrink-0">
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        className="size-6 shrink-0"
      />
      {showPresence ? <PresenceDot status={status} size="xs" ring="card" /> : null}
    </span>
  );
}
