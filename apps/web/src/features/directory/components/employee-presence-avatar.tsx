import type { UserListItem } from '@nodus/contracts';

import { PresenceDot } from '../../../shared/socket/presence-dot.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useEmployeePresence } from '../api/presence.js';

/**
 * Аватар сотрудника (`size-6`) с компактной точкой присутствия `6 px` (#772, #1225):
 * используется в списке сотрудников и правой панели отдела («Структура»).
 */
export function EmployeePresenceAvatar({
  user,
}: {
  user: Pick<UserListItem, 'id' | 'displayName' | 'avatarUrl'>;
}) {
  const status = useEmployeePresence(user.id);

  return (
    <span className="relative inline-flex shrink-0">
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        className="size-6 shrink-0"
      />
      <PresenceDot status={status} size="xs" ring="card" />
    </span>
  );
}
