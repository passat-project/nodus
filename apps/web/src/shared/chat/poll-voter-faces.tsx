import type { UserRef } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../ui/person-avatar.js';

/**
 * Стопка аватаров проголосовавших (#1121, #1359): слева направо внахлёст,
 * передний — левый (правые уходят под него). Принимает `UserRef[]` напрямую
 * из батч-DTO (`recentVoters`/`sampleVoters`). Имена — в подсказке при наведении.
 */
export function PollVoterFaces({
  users,
  size = 'md',
  ringClass = 'ring-current/20',
}: {
  users: readonly UserRef[];
  /** md = 18px (шапка опроса), sm = 16px (строка варианта). */
  size?: 'sm' | 'md';
  ringClass?: string;
}) {
  if (users.length === 0) return null;
  const avatarClass = size === 'sm' ? 'size-[0.8rem]' : 'size-[0.9rem]';
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1">
      {users.slice(0, 3).map((user, index) => (
        <span
          key={user.id}
          className="relative inline-flex shrink-0"
          style={{ zIndex: users.length - index }}
        >
          <PersonAvatar
            name={user.displayName}
            avatarUrl={user.avatarUrl}
            decorative
            className={cn(avatarClass, 'ring-1', ringClass)}
            fallbackClass="text-[8px]"
          />
        </span>
      ))}
    </span>
  );
}
