import type { ChatMessage, PollVoter, PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Check, Lock, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../lib/format.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { PollCardMenu } from './poll-card-menu.js';
import { PollCloseDialog, PollVotersDialog } from './poll-card-dialogs.js';
import { usePollClose, usePollExport, usePollVoters, usePollVote } from './poll-mutations.js';

/**
 * Карточка опроса в ленте (#1121): вопрос, варианты с результатами,
 * «мой голос», голосование, список голосующих, закрытие и Excel. Живёт
 * ВНУТРИ пузыря/поста (заливку задаёт хост), поэтому все тона — через
 * `current`: карточка одинаково читается на bubble-out и bubble-in, в обеих
 * темах. Никаких node-* примитивов — это не панель, а сообщение.
 */
export function PollCard({
  message,
  disabled = false,
}: {
  message: ChatMessage;
  /** Режим выделения: интерактивы гаснут, клик уходит строке. */
  disabled?: boolean;
}) {
  const poll = message.poll;
  if (!poll) return null;
  return <PollCardBody message={message} poll={poll} disabled={disabled} />;
}

function PollCardBody({
  message,
  poll,
  disabled,
}: {
  message: ChatMessage;
  poll: PollView;
  disabled: boolean;
}) {
  const vote = usePollVote(message.conversationId);
  const close = usePollClose(message.conversationId);
  const exportFile = usePollExport(message.conversationId);
  const [selected, setSelected] = useState<string[]>(poll.myOptionIds);
  const [votersOpen, setVotersOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  // Автозакрытие (#1121): сервер закрывает лениво по closesAt, но открытая
  // карточка должна переключиться в «завершён» без рефетча — локальный таймер.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (poll.closed || !poll.closesAt) return;
    const at = new Date(poll.closesAt).getTime();
    if (at <= Date.now()) {
      setNow(Date.now());
      return;
    }
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(at - Date.now() + 50, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [poll.closed, poll.closesAt]);
  const closedNow =
    poll.closed || (poll.closesAt !== null && new Date(poll.closesAt).getTime() <= now);
  const canVoteNow = poll.canVote && !closedNow;

  // Серверная истина после голоса/правки: синхронизировать локальный выбор.
  useEffect(() => {
    setSelected(poll.myOptionIds);
  }, [poll.pollId, poll.myOptionIds]);

  const voted = poll.myOptionIds.length > 0;
  const showResults = poll.resultsVisible || closedNow;
  // Открытый опрос с видимыми результатами: сервер разрешит и список
  // голосующих — из него собираем аватары по вариантам.
  const showVoters = poll.resultsVisible && !poll.anonymous && poll.totalVoters > 0;
  const voters = usePollVoters(message.conversationId, message.id, showVoters);
  const votersByOption = useMemo(() => {
    const map = new Map<string, PollVoter[]>();
    for (const voter of voters.data?.items ?? []) {
      for (const optionId of voter.optionIds) {
        const list = map.get(optionId) ?? [];
        if (list.length < 3) list.push(voter);
        map.set(optionId, list);
      }
    }
    return map;
  }, [voters.data]);
  // Один выбор без переголосования — необратимый: клик по варианту только
  // выбирает, голос записывает кнопка «Голосовать» (случайный тап не решает).
  const confirmVote = !poll.multiple && !poll.revote;
  const localPick = poll.multiple || confirmVote;

  function toggleOption(optionId: string): void {
    if (disabled || !canVoteNow || vote.isPending) return;
    if (!poll.multiple && !confirmVote) {
      vote.mutate({ messageId: message.id, optionIds: [optionId] });
      return;
    }
    if (!poll.multiple) {
      setSelected([optionId]);
      return;
    }
    setSelected((current) =>
      current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId],
    );
  }

  function submitVote(): void {
    if (selected.length === 0 || disabled || !canVoteNow) return;
    vote.mutate({ messageId: message.id, optionIds: selected });
  }

  function openVoters(): void {
    setVotersOpen(true);
  }

  return (
    <div
      className={cn(
        'flex w-[min(100%,30rem)] max-w-full flex-col gap-1.5',
        disabled && 'pointer-events-none',
      )}
      role="group"
      aria-label={poll.question}
    >
      <div className="flex items-start justify-between gap-1">
        <span className="min-w-0 text-sm leading-snug font-semibold wrap-break-word">
          {poll.question}
        </span>
        <PollCardMenu
          conversationId={message.conversationId}
          messageId={message.id}
          poll={poll}
          closedNow={closedNow}
          onClose={() => setCloseOpen(true)}
          onExport={() => exportFile.mutate({ messageId: message.id })}
          exportPending={exportFile.isPending}
        />
      </div>

      <div
        className="flex flex-col gap-0.5"
        role={poll.multiple ? 'group' : 'radiogroup'}
        aria-label={ui.chat.poll.options}
      >
        {poll.options.map((option) => {
          const percent =
            poll.totalVoters > 0 ? Math.round((option.votes / poll.totalVoters) * 100) : 0;
          const selectedNow = localPick ? selected.includes(option.id) : option.mine;
          const canPress = !disabled && canVoteNow && !vote.isPending && !(poll.multiple && voted);

          // Результаты — как в Telegram: процент и вариант сверху; снизу
          // галочка своего выбора, шкала, аватары голосующих и число.
          if (showResults) {
            const avatars = votersByOption.get(option.id) ?? [];
            return (
              <button
                key={option.id}
                type="button"
                role={poll.multiple ? 'checkbox' : 'radio'}
                aria-checked={selectedNow}
                disabled={!canPress}
                onClick={() => toggleOption(option.id)}
                className={cn(
                  'flex w-full flex-col gap-0.5 rounded-lg py-1 pr-2.5 text-left text-sm transition-colors',
                  canPress
                    ? selectedNow
                      ? 'cursor-pointer'
                      : 'cursor-pointer hover:bg-current/5'
                    : 'cursor-default',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      'w-11 shrink-0 text-sm tabular-nums',
                      selectedNow ? 'font-semibold' : 'text-current/70',
                    )}
                  >
                    {percent}%
                  </span>
                  <span
                    className={cn('min-w-0 flex-1 wrap-break-word', selectedNow && 'font-semibold')}
                  >
                    {option.text}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
                    {selectedNow ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
                  </span>
                  <span
                    className="block h-1 flex-1 overflow-hidden rounded-full bg-current/10"
                    aria-hidden
                  >
                    <span
                      className={cn(
                        'block h-full rounded-full transition-[width] duration-300',
                        selectedNow ? 'bg-current/60' : 'bg-current/40',
                      )}
                      style={{ width: `${percent}%` }}
                    />
                  </span>
                  <span className="flex w-12 shrink-0 justify-end" aria-hidden>
                    <span className="flex items-center gap-0.5">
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
                  <span
                    className={cn(
                      'w-8 shrink-0 text-right text-xs tabular-nums',
                      selectedNow ? 'text-current' : 'text-current/70',
                    )}
                    title={ui.chat.poll.votes(option.votes)}
                  >
                    {option.votes}
                  </span>
                </span>
              </button>
            );
          }

          return (
            <button
              key={option.id}
              type="button"
              role={poll.multiple ? 'checkbox' : 'radio'}
              aria-checked={selectedNow}
              disabled={!canPress}
              onClick={() => toggleOption(option.id)}
              className={cn(
                'flex min-h-9 w-full items-center gap-2 rounded-lg py-1.5 pr-2.5 text-left text-sm transition-colors',
                canPress ? 'cursor-pointer hover:bg-current/10' : 'cursor-default',
              )}
            >
              <span
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center border border-current/40',
                  poll.multiple ? 'rounded-[4px]' : 'rounded-full',
                  selectedNow && 'border-current bg-current/20',
                )}
                aria-hidden
              >
                {selectedNow ? <Check className="size-3" strokeWidth={3} /> : null}
              </span>
              <span
                className={cn('min-w-0 flex-1 wrap-break-word', selectedNow && 'font-semibold')}
              >
                {option.text}
              </span>
            </button>
          );
        })}
      </div>

      {localPick && canVoteNow && !voted ? (
        <button
          type="button"
          onClick={submitVote}
          disabled={selected.length === 0 || disabled || vote.isPending}
          className="h-8 self-start rounded-lg bg-current/10 px-3 text-sm font-medium transition-colors hover:bg-current/15 disabled:cursor-default disabled:opacity-50"
        >
          {ui.chat.poll.vote}
        </button>
      ) : null}

      {showVoters || poll.anonymous || poll.multiple || closedNow || poll.closesAt ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-current/70">
          {showVoters ? null : <span>{ui.chat.poll.votedCount(poll.totalVoters)}</span>}
          {poll.anonymous ? (
            <span className="inline-flex items-center gap-1">
              <Lock className="size-3" strokeWidth={2} aria-hidden />
              {ui.chat.poll.anonymousNote}
            </span>
          ) : null}
          {poll.multiple ? <span>{ui.chat.poll.multipleNote}</span> : null}
          {closedNow ? (
            <span>{ui.chat.poll.closed}</span>
          ) : poll.closesAt ? (
            <span>{ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))}</span>
          ) : null}
        </div>
      ) : null}

      {showVoters ? (
        <button
          type="button"
          onClick={openVoters}
          disabled={disabled}
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-current/10 text-xs font-medium transition-colors hover:bg-current/15 disabled:cursor-default disabled:opacity-50"
        >
          <Users className="size-3.5" strokeWidth={2} aria-hidden />
          {ui.chat.poll.viewVotes(poll.totalVoters)}
        </button>
      ) : null}

      <PollVotersDialog
        conversationId={message.conversationId}
        messageId={message.id}
        question={poll.question}
        options={poll.options}
        open={votersOpen}
        onOpenChange={setVotersOpen}
      />

      <PollCloseDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        onConfirm={() => {
          setCloseOpen(false);
          close.mutate({ messageId: message.id });
        }}
        pending={close.isPending}
      />
    </div>
  );
}
