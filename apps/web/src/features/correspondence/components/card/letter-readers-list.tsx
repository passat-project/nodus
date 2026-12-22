import { Check } from 'lucide-react';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';

const t = ui.letters.resolutionBlock;

/**
 * Ознакомление (#463): получатели письма «Для ознакомления» и их отметки
 * «Ознакомлен» — по раунду сбора, если он открыт, иначе список получателей.
 * Строка — аватар, имя и состояние; «n/m» у заголовка.
 */
export function LetterReadersList({ letter }: { letter: LetterDetail }) {
  const entries = letter.press?.entries ?? [];
  const pressed = new Set(entries.filter((e) => e.state === 'pressed').map((e) => e.userId));
  const total = letter.readers.length;

  return (
    <section>
      <div className="flex h-7 items-center gap-3">
        <NodeLabel label={t.readers} />
        <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
          {pressed.size}/{total}
        </span>
      </div>
      <div className="mt-1 flex flex-col">
        {letter.readers.map((reader) => {
          const done = pressed.has(reader.id);
          return (
            <div key={reader.id} className="flex min-h-8 items-center gap-2.5 py-1">
              <PersonAvatar
                name={reader.displayName}
                avatarUrl={reader.avatarUrl}
                className="size-5"
              />
              <span
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-1.5 text-sm',
                  done && 'text-muted-foreground',
                )}
              >
                <span className="truncate">{withoutPatronymic(reader.displayName)}</span>
                <UserDeactivatedBadge user={reader} />
              </span>
              <span
                className={cn(
                  'flex shrink-0 items-center gap-1 text-label-sm',
                  done ? 'text-success' : 'text-muted-foreground',
                )}
              >
                {done ? <Check className="size-3.5" strokeWidth={2} /> : null}
                {done ? t.readerPressed : t.readerWaiting}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
