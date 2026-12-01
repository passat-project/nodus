import type { PollVoter } from '@nodus/contracts';

import { PersonAvatar } from '../ui/person-avatar.js';

/**
 * Стопка аватаров проголосовавших (#1121): слева направо внахлёст, ровно
 * по одной линии — каждый следующий сдвинут только в сторону. Имена — в
 * подсказке при наведении.
 */
export function PollVoterFaces({ voters }: { voters: PollVoter[] }) {
  return (
    <span className="flex items-center -space-x-1">
      {voters.map((voter) => (
        <PersonAvatar
          key={voter.user.id}
          name={voter.user.displayName}
          avatarUrl={voter.user.avatarUrl}
          decorative
          className="size-3.5 ring-1 ring-current/20"
          fallbackClass="text-[7px]"
        />
      ))}
    </span>
  );
}
