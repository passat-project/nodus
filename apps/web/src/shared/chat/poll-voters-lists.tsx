import type { PollOptionView, PollVoter, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { formatDateTimeShort } from '../lib/format.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { UserDeactivatedBadge } from '../ui/user-deactivated-badge.js';

/** Начальный лимит показанных голосов под каждым вариантом до «Показать ещё». */
const INITIAL_OPTION_VOTERS = 5;

/** Заглушка пустого/ошибочного состояния внутри окна результатов опроса. */
export function PollResultsNotice({ text }: { text: string }) {
  return <div className="py-10 text-center text-sm text-muted-foreground">{text}</div>;
}

/** Вкладка «По вариантам»: каждый вариант со шкалой, долей и списком голосов (#1359). */
export function PollByOptionList({
  options,
  totalVoters,
  votersByOption,
  expanded,
  onExpand,
}: {
  options: PollOptionView[];
  totalVoters: number;
  votersByOption: Map<string, PollVoter[]>;
  expanded: Record<string, boolean>;
  onExpand: (optionId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      {options.map((option) => {
        const list = votersByOption.get(option.id) ?? [];
        // Компонент рендерится только при загруженном voters.data, поэтому 0 — истинное значение.
        const count = list.length;
        const percent = totalVoters > 0 ? Math.round((count / totalVoters) * 100) : 0;
        const showAll = Boolean(expanded[option.id]);
        const visible = showAll ? list : list.slice(0, INITIAL_OPTION_VOTERS);
        const hiddenCount = list.length - visible.length;
        return (
          <div
            key={option.id}
            className="flex flex-col gap-2 rounded-xl border border-border bg-muted/20 p-3"
          >
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="min-w-0 font-medium wrap-break-word">{option.text}</span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {count} · {percent}%
              </span>
            </div>
            <div className="h-[4px] w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>
            {visible.length > 0 ? (
              <div className="flex flex-col gap-1 pt-0.5">
                {visible.map((item) => (
                  <div key={item.user.id} className="flex items-center gap-2 py-0.5 text-sm">
                    <PersonAvatar
                      name={item.user.displayName}
                      avatarUrl={item.user.avatarUrl}
                      className="size-6 shrink-0"
                      decorative
                    />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span className="truncate">{item.user.displayName}</span>
                      <UserDeactivatedBadge user={item.user} />
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {formatDateTimeShort(item.votedAt)}
                    </span>
                  </div>
                ))}
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => onExpand(option.id)}
                    className="self-start pl-8 text-xs font-medium text-primary hover:underline"
                  >
                    {ui.chat.poll.resultsShowMore(hiddenCount)}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** Вкладка «Все голоса»: алфавитный список с выбранными пунктами и временем (#1359). */
export function PollAllVotersList({
  items,
  optionById,
}: {
  items: PollVoter[];
  optionById: Map<string, PollOptionView>;
}) {
  if (items.length === 0) return <PollResultsNotice text={ui.chat.poll.votersEmpty} />;
  return (
    <div className="flex flex-col gap-1">
      {items.map((item) => (
        <div key={item.user.id} className="flex items-start gap-2.5 rounded-lg px-1.5 py-1.5">
          <PersonAvatar
            name={item.user.displayName}
            avatarUrl={item.user.avatarUrl}
            className="mt-0.5 size-6 shrink-0"
            decorative
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <span className="truncate">{item.user.displayName}</span>
              <UserDeactivatedBadge user={item.user} />
            </span>
            <span className="block text-xs text-muted-foreground">
              {item.optionIds
                .map((id) => optionById.get(id)?.text)
                .filter((text): text is string => Boolean(text))
                .join(', ')}
            </span>
          </span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
            {formatDateTimeShort(item.votedAt)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Вкладка «Не голосовали»: действующие участники беседы без голоса (#1359). */
export function PollNonVotersList({ users }: { users: UserRef[] }) {
  if (users.length === 0) return <PollResultsNotice text={ui.chat.poll.resultsAllVoted} />;
  return (
    <div className="flex flex-col gap-1">
      {users.map((user) => (
        <div key={user.id} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
          <PersonAvatar
            name={user.displayName}
            avatarUrl={user.avatarUrl}
            className="size-6 shrink-0"
            decorative
          />
          <span className="min-w-0 flex-1 truncate text-sm">{user.displayName}</span>
        </div>
      ))}
    </div>
  );
}
