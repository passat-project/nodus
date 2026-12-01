import type { PollView, PollVoter } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Check } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../ui/person-avatar.js';

/**
 * Строка результата опроса — раскладка Telegram (#1121): процент, текст,
 * число голосов и аватары проголосовавших в одной строке; под процентом —
 * галочка своего выбора, под текстом — шкала. Числа стоят ровной колонкой,
 * аватары — справа от них.
 */
export function PollOptionResult({
  option,
  percent,
  selectedNow,
  canPress,
  multiple,
  avatars,
  onSelect,
}: {
  option: PollView['options'][number];
  percent: number;
  selectedNow: boolean;
  canPress: boolean;
  multiple: boolean;
  avatars: PollVoter[];
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={selectedNow}
      disabled={!canPress}
      onClick={onSelect}
      className={cn(
        'grid w-full grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5 rounded-lg py-0.5 pr-2.5 text-left text-sm transition-colors',
        canPress
          ? selectedNow
            ? 'cursor-pointer'
            : 'cursor-pointer hover:bg-current/5'
          : 'cursor-default',
      )}
    >
      <span
        className={cn('text-sm tabular-nums', selectedNow ? 'font-semibold' : 'text-current/70')}
      >
        {percent}%
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('min-w-0 flex-1 wrap-break-word', selectedNow && 'font-semibold')}>
          {option.text}
        </span>
        <span
          className={cn(
            'w-7 shrink-0 text-right text-xs tabular-nums',
            selectedNow ? 'text-current' : 'text-current/70',
          )}
          title={ui.chat.poll.votes(option.votes)}
        >
          {option.votes}
        </span>
        <span className="flex w-6 shrink-0 justify-end" aria-hidden>
          <span className="flex -space-x-1">
            {avatars.map((voter) => (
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
        </span>
      </span>
      <span className="flex h-4 items-center justify-center" aria-hidden>
        {selectedNow ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
      </span>
      <span className="block h-1 overflow-hidden rounded-full bg-current/10" aria-hidden>
        <span
          className={cn(
            'block h-full rounded-full transition-[width] duration-300',
            selectedNow ? 'bg-current/60' : 'bg-current/40',
          )}
          style={{ width: `${percent}%` }}
        />
      </span>
    </button>
  );
}
