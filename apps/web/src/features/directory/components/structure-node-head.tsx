import { UserRound, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardHead } from '../lib/department-card-stats.js';

/**
 * Строка руководителя карточки (#1287): аватар по центру компактного блока
 * «ФИО + должность». Имя и должность могут занимать до двух строк, но только
 * естественно: если оба влезли в одну строку, между ними нет пустой строки —
 * блок просто центрируется у аватара. Чип команды стоит на первой строке
 * имени (справа от него), на второй строке не дублируется. Полный текст —
 * в `title`.
 */
export function StructureNodeHead({
  head,
  teamCount,
}: {
  head: DepartmentCardHead | null;
  teamCount: number;
}) {
  const name = head?.name ?? ui.employees.noHead;

  return (
    <span className="mt-2.5 flex items-center gap-2">
      {head ? (
        <PersonAvatar
          name={head.name}
          avatarUrl={head.avatarUrl}
          className="size-[36px] shrink-0"
        />
      ) : (
        <span
          title={ui.employees.noHead}
          className="flex size-[38px] shrink-0 items-center justify-center rounded-full border border-dashed border-border"
        >
          <UserRound className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex w-full min-w-0 items-start gap-1.5" title={name}>
          <span
            data-head-name
            style={{ maxWidth: 'calc(100% - 50px)' }}
            className={cn(
              'line-clamp-2 min-w-0 break-words text-sm',
              head ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {name}
          </span>
          <CountBadge
            count={teamCount}
            max={null}
            size="xs"
            tone="muted"
            title={ui.employees.teamCount}
            icon={<Users className="size-[0.6rem]" strokeWidth={1.75} aria-hidden />}
            className="shrink-0 rounded-full border border-border px-1.5"
            data-team-count
          />
        </span>
        {head?.positionName ? (
          <span
            data-head-position
            className="line-clamp-2 min-w-0 break-words text-label-sm text-muted-foreground"
            title={head.positionName}
          >
            {head.positionName}
          </span>
        ) : null}
      </span>
    </span>
  );
}
