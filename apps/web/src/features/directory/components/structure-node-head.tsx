import { UserRound, Users } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DepartmentCardHead } from '../lib/department-card-stats.js';
import { splitBalancedTwoLines } from '../lib/structure-head-lines.js';

/** Запас первой строки ФИО под чип команды (в «символах» ширины слова). */
const NAME_FIRST_LINE_RESERVE = 8;

/**
 * Строка руководителя карточки (#1287): аватар по центру объединённого блока
 * «ФИО + должность», без пустых межполевых зон.
 *
 * Если владелец включил общий двухстрочный режим (в дереве есть ФИО/должность
 * в две строки), ФИО и должность принудительно делятся на две строки по словам:
 * первая строка начинается с фамилии, 3+ слов — максимально ровно по ширине,
 * одно слово оставляет вторую строку пустой. Чип команды стоит на первой
 * строке сразу после ФИО; fallback «Руководитель не назначен» следует тому же
 * двухстрочному режиму. Без режима значения идут естественно (1–2 строки).
 */
export function StructureNodeHead({
  head,
  teamCount,
  forceNameTwo = false,
  forcePositionTwo = false,
}: {
  head: DepartmentCardHead | null;
  teamCount: number;
  /** Общий режим: все ФИО (и fallback) — ровно две строки. */
  forceNameTwo?: boolean;
  /** Общий режим: все должности — ровно две строки. */
  forcePositionTwo?: boolean;
}) {
  const name = head?.name ?? ui.employees.noHead;
  const nameSplit = forceNameTwo
    ? splitBalancedTwoLines(name, { firstLineReserve: NAME_FIRST_LINE_RESERVE })
    : null;
  const positionSplit =
    forcePositionTwo && head?.positionName ? splitBalancedTwoLines(head.positionName) : null;
  const nameColor = head ? 'text-foreground' : 'text-muted-foreground';
  const badge = (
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
  );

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
      <span className="min-w-0 flex-1">
        {/* Единый блок: имя и должность без отдельных min-height и зазоров. */}
        <span
          data-structure-field="head"
          style={{ minHeight: 'var(--structure-head-min-h, 0px)' }}
          className="flex min-h-0 min-w-0 flex-col justify-center"
        >
          {nameSplit ? (
            <span className="flex min-w-0 flex-col" title={name}>
              <span className="flex min-w-0 items-center gap-1.5">
                <span data-head-name-line="1" className={cn('min-w-0 truncate text-sm', nameColor)}>
                  {nameSplit.first}
                </span>
                {badge}
              </span>
              <span
                data-head-name-line="2"
                aria-hidden={nameSplit.second ? undefined : true}
                className={cn('min-w-0 truncate text-sm', nameColor)}
              >
                {nameSplit.second || '\u00A0'}
              </span>
            </span>
          ) : (
            <span className="flex w-full min-w-0 items-center gap-1.5" title={name}>
              <span
                data-structure-field={head ? 'head-name' : undefined}
                style={{ maxWidth: 'calc(100% - 50px)' }}
                className={cn('line-clamp-2 min-w-0 text-balance text-sm', nameColor)}
              >
                {name}
              </span>
              {badge}
            </span>
          )}

          {head?.positionName ? (
            positionSplit ? (
              <span className="flex min-w-0 flex-col" title={head.positionName}>
                <span
                  data-position-line="1"
                  className="min-w-0 truncate text-label-sm text-muted-foreground"
                >
                  {positionSplit.first}
                </span>
                <span
                  data-position-line="2"
                  aria-hidden={positionSplit.second ? undefined : true}
                  className="min-w-0 truncate text-label-sm text-muted-foreground"
                >
                  {positionSplit.second || '\u00A0'}
                </span>
              </span>
            ) : (
              <span
                data-structure-field="position"
                className="line-clamp-2 text-label-sm text-muted-foreground"
                title={head.positionName}
              >
                {head.positionName}
              </span>
            )
          ) : null}
        </span>
      </span>
    </span>
  );
}
