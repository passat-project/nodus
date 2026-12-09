import { UserRound, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardHead } from '../lib/department-card-stats.js';

/**
 * Строка руководителя карточки (#1287): аватар по центру компактного блока
 * «ФИО + должность». Имя, должность и fallback — строго одна строка с
 * многоточием; полный текст остаётся в `title`. Чип команды — сразу после
 * имени на той же строке. Вторые строки здесь не резервируются: карточка
 * должна быть компактной (вердикт владельца 09.12.2026).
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
        <span className="flex w-full min-w-0 items-center gap-1.5" title={name}>
          <span
            data-head-name
            className={cn(
              'min-w-0 truncate text-sm',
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
            className="min-w-0 truncate text-label-sm text-muted-foreground"
            title={head.positionName}
          >
            {head.positionName}
          </span>
        ) : null}
      </span>
    </span>
  );
}
