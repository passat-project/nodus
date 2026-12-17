import { ChevronDown, ChevronRight } from 'lucide-react';
import { ui, type UserRef } from '@nodus/contracts';

import { plural } from '../lib/format.js';
import { PersonAvatar } from '../ui/person-avatar.js';

/** Максимальное число мини-аватарок участников в стеке кнопки спойлера. */
const MAX_STACK_AVATARS = 4;

/**
 * Компактная кнопка-спойлер для пачки прочитанных системных логов (#1458, #733):
 * идёт во всю ширину ленты (вровень с системными строками, без отступа под аватар),
 * стоит всегда под пачкой и раскрывает историю вверх. Для многодневных пачек
 * показывает компактный диапазон дат (`09.12–11.12`); чисто системные события
 * («Система Nodus», просрочка) в стек аватарок не попадают.
 */
export function SystemLogCollapseRow({
  count,
  authors,
  dateRange,
  collapsed,
  onToggle,
}: {
  count: number;
  authors: readonly UserRef[];
  /** Диапазон дат («09.12–11.12»), если пачка охватывает несколько дней. */
  dateRange?: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const eventsWord = plural(count, ui.chat.transitionBlock.systemCollapse.events);
  const label = collapsed
    ? `${count} ${eventsWord}`
    : `${ui.chat.transitionBlock.systemCollapse.collapse} (${count} ${eventsWord})`;

  return (
    <div className="flex w-full min-w-0 py-0.5">
      <button
        type="button"
        data-journal-row=""
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {collapsed ? (
            <ChevronRight className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
          ) : (
            <ChevronDown className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
          )}
          <span className="truncate font-medium">{label}</span>
          {collapsed && dateRange ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80 tabular-nums">
              · {dateRange}
            </span>
          ) : null}
        </span>
        {collapsed && authors.length > 0 ? (
          <span className="flex shrink-0 items-center -space-x-1.5">
            {authors.slice(0, MAX_STACK_AVATARS).map((author) => (
              <PersonAvatar
                key={author.id}
                name={author.displayName}
                avatarUrl={author.avatarUrl}
                className="size-4 ring-1 ring-card"
                fallbackClass="text-[9px]"
              />
            ))}
            {authors.length > MAX_STACK_AVATARS ? (
              <span className="ml-2 font-mono text-[10px] text-muted-foreground tabular-nums">
                +{authors.length - MAX_STACK_AVATARS}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </div>
  );
}
