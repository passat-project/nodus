import type { PollVoter } from '@nodus/contracts';

import { PersonAvatar } from '../ui/person-avatar.js';

/**
 * Стопка аватаров проголосовавших (#1121): слева направо внахлёст, ближе
 * друг к другу; передний — левый (правые уходят под него). Имена — в
 * подсказке при наведении.
 */
export function PollVoterFaces({ voters }: { voters: PollVoter[] }) {
  return (
    <span className="flex items-center -space-x-1.5">
      {voters.map((voter, index) => (
        <span
          key={voter.user.id}
          className="relative inline-flex shrink-0"
          style={{ zIndex: voters.length - index }}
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
