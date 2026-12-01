import type { PollVoter } from '@nodus/contracts';

import { PersonAvatar } from '../ui/person-avatar.js';

/**
 * Стопка аватаров проголосовавших (#1121): слева направо «лесенкой» —
 * каждый следующий аватар ниже предыдущего. Имена — в подсказке.
 */
export function PollVoterFaces({ voters }: { voters: PollVoter[] }) {
  return (
    <span className="flex items-center -space-x-1">
      {voters.map((voter, index) => (
        <span
          key={voter.user.id}
          className="inline-flex shrink-0"
          style={index > 0 ? { transform: `translateY(${index * 3}px)` } : undefined}
        >
          <PersonAvatar
            name={voter.user.displayName}
            avatarUrl={voter.user.avatarUrl}
            decorative
            className="size-3.5 ring-1 ring-current/20"
            fallbackClass="text-[7px]"
          />
        </span>
      ))}
    </span>
  );
}
