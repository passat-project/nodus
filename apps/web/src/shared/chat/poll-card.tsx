import type { ChatMessage, PollVoter, PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Check, Clock, Flag, ListChecks, Lock, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../lib/format.js';
import { PollCardMenu } from './poll-card-menu.js';
import { PollCloseDialog, PollVotersDialog } from './poll-card-dialogs.js';
import { PollAddOptionAction } from './poll-add-option.js';
import { PollOptionResult } from './poll-option-result.js';
import { PollVoterFaces } from './poll-voter-faces.js';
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
  votersLink = 'inline',
}: {
  message: ChatMessage;
  /** Режим выделения: интерактивы гаснут, клик уходит строке. */
  disabled?: boolean;
  /** Где ссылка «Посмотреть голоса»: в карточке (посты) или в нижней
   *  строке пузыря чата (chat-message рисует её сам). */
  votersLink?: 'inline' | 'none';
}) {
  const poll = message.poll;
  if (!poll) return null;
  return <PollCardBody message={message} poll={poll} disabled={disabled} votersLink={votersLink} />;
}

function PollCardBody({
  message,
  poll,
  disabled,
  votersLink,
}: {
  message: ChatMessage;
  poll: PollView;
  disabled: boolean;
  votersLink: 'inline' | 'none';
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
  const canAddOption = !closedNow && poll.options.length < 12;
  // Открытый опрос с видимыми результатами: сервер разрешит и список
  // голосующих — из него собираем аватары по вариантам.
  const showVoters = poll.resultsVisible && !poll.anonymous && poll.totalVoters > 0;
  const voters = usePollVoters(message.conversationId, message.id, showVoters);
  const votersByOption = useMemo(() => {
    const map = new Map<string, PollVoter[]>();
    for (const voter of voters.data?.items ?? []) {
      for (const optionId of voter.optionIds) {
        const list = map.get(optionId) ?? [];
        if (list.length < 2) list.push(voter);
        map.set(optionId, list);
      }
    }
    return map;
  }, [voters.data]);
  const topVoters = voters.data?.items.slice(0, 3) ?? [];
  const showInlineVoters = votersLink === 'inline';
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
        'flex w-fit min-w-[7cm] max-w-[17cm] flex-col gap-1.5',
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

      {showVoters ? (
        <div className="flex items-center gap-1.5 text-xs text-current/60">
          <span>{ui.chat.poll.label}</span>
          <span aria-hidden>
            <PollVoterFaces voters={topVoters} />
          </span>
        </div>
      ) : null}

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

          if (showResults) {
            return (
              <PollOptionResult
                key={option.id}
                option={option}
                percent={percent}
                selectedNow={selectedNow}
                canPress={canPress}
                multiple={poll.multiple}
                avatars={votersByOption.get(option.id) ?? []}
                onSelect={() => toggleOption(option.id)}
              />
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

      {canAddOption ? (
        <PollAddOptionAction
          conversationId={message.conversationId}
          messageId={message.id}
          disabled={disabled}
        />
      ) : null}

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

      {poll.anonymous || poll.multiple || closedNow || poll.closesAt ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-current/70">
          {poll.anonymous ? (
            <span className="inline-flex items-center" title={ui.chat.poll.anonymousNote}>
              <Lock className="size-3.5" strokeWidth={2} aria-hidden />
              <span className="sr-only">{ui.chat.poll.anonymousNote}</span>
            </span>
          ) : null}
          {poll.multiple ? (
            <span className="inline-flex items-center" title={ui.chat.poll.multipleNote}>
              <ListChecks className="size-3.5" strokeWidth={2} aria-hidden />
              <span className="sr-only">{ui.chat.poll.multipleNote}</span>
            </span>
          ) : null}
          {closedNow ? (
            <span className="inline-flex items-center" title={ui.chat.poll.closed}>
              <Flag className="size-3.5" strokeWidth={2} aria-hidden />
              <span className="sr-only">{ui.chat.poll.closed}</span>
            </span>
          ) : poll.closesAt ? (
            <span
              className="inline-flex items-center"
              title={ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))}
            >
              <Clock className="size-3.5" strokeWidth={2} aria-hidden />
              <span className="sr-only">
                {ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      {showInlineVoters ? (
        <button
          type="button"
          onClick={openVoters}
          disabled={disabled}
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-current/70 transition-colors hover:text-current disabled:cursor-default disabled:opacity-50"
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
        anonymous={poll.anonymous}
        resultsVisible={poll.resultsVisible}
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
