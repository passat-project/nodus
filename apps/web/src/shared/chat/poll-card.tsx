import type { ChatMessage, PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Clock, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../lib/format.js';
import { chatKeys } from './chat-keys.js';
import { PollAddOptionAction } from './poll-add-option.js';
import { PollCloseDialog, PollVotersDialog } from './poll-card-dialogs.js';
import { PollCardMenu } from './poll-card-menu.js';
import { PollOptionChoice, PollOptionResult } from './poll-option-result.js';
import { PollVoterFaces } from './poll-voter-faces.js';
import {
  invalidatePollVoters,
  usePollClose,
  usePollExport,
  usePollVote,
} from './poll-mutations.js';

/**
 * Карточка опроса в ленте (#1121, #1359) по канону Telegram:
 * - шапка: вопрос + лаконичный подзаголовок («Опрос» / «Анонимный опрос» /
 *   «Опрос завершён») + стопка аватаров из батч-DTO `recentVoters` (без N+1
 *   запросов и лишнего слова «Проголосовали»);
 * - до голоса (даже для автора/админа): чистый список радиокнопок/чекбоксов
 *   без преждевременных `0%` и полос;
 * - после голоса или закрытия: режим просмотра (варианты не кликабельны;
 *   отмена голоса — через «⋯» или ПКМ по пузырю);
 * - единый фиксированный нижний центральный слот без разделительной линии и
 *   без прыжков высоты (`Δh = 0px`): при выборе вариантов счётчик плавно
 *   сменяется чистой текстовой кнопкой «Голосовать», после голоса —
 *   «Посмотреть голоса (N)».
 */
export function PollCard({
  message,
  mine = false,
  disabled = false,
}: {
  message: ChatMessage;
  /** Свой пузырь (`bubble-out`) vs чужой (`bubble-in`) — для точного акцента. */
  mine?: boolean;
  /** Режим выделения: интерактивы гаснут, клик уходит строке. */
  disabled?: boolean;
}) {
  const poll = message.poll;
  if (!poll) return null;
  return <PollCardBody message={message} poll={poll} mine={mine} disabled={disabled} />;
}

function PollCardBody({
  message,
  poll,
  mine,
  disabled,
}: {
  message: ChatMessage;
  poll: PollView;
  mine: boolean;
  disabled: boolean;
}) {
  const vote = usePollVote(message.conversationId);
  const close = usePollClose(message.conversationId);
  const exportFile = usePollExport(message.conversationId);
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string[]>(poll.myOptionIds);
  const [votersOpen, setVotersOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  // Сообщение ещё не подтверждено сервером (темп, seq=0): id не серверный —
  // голосование/добавление/меню ждут подтверждения, иначе 404 (#1121).
  const pending = message.seq === 0;
  // Автозакрытие (#1121): сервер закрывает лениво по closesAt, но открытая
  // карточка должна переключиться в «завершён» без рефетча — локальный таймер.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (poll.closed || !poll.closesAt) return;
    const at = new Date(poll.closesAt).getTime();
    if (at <= Date.now()) {
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(message.conversationId) });
      invalidatePollVoters(queryClient, message.conversationId, message.id);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setNow(Date.now());
        void queryClient.invalidateQueries({
          queryKey: chatKeys.messages(message.conversationId),
        });
        invalidatePollVoters(queryClient, message.conversationId, message.id);
      },
      Math.min(at - Date.now() + 50, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [poll.closed, poll.closesAt, now, queryClient, message.conversationId, message.id]);

  const closedNow =
    poll.closed || (poll.closesAt !== null && new Date(poll.closesAt).getTime() <= now);
  const voted = poll.myOptionIds.length > 0;
  // Карточка переходит к процентам и шкалам только после голоса или закрытия:
  // автор/админ до своего голоса видит чистую форму без «0%», но всегда может
  // открыть окно результатов по нижней ссылке (#1359).
  const showResults = voted || closedNow;
  const canVoteNow = poll.canVote && !closedNow && !pending && !voted;
  const canAddOption = poll.canAddOption && !closedNow && !pending;

  // Серверная истина после голоса/отмены/правки: синхронизировать локальный
  // черновик только когда серверный набор `myOptionIds` реально изменился.
  const serverIds = poll.myOptionIds;
  const serverKey = `${poll.pollId}:${serverIds.join(',')}`;
  const lastServerKey = useRef(serverKey);
  useEffect(() => {
    if (lastServerKey.current === serverKey) return;
    lastServerKey.current = serverKey;
    setSelected(serverIds);
  }, [serverKey, serverIds]);

  // Один выбор без переголосования — необратимый: клик сначала отмечает пункт
  // и меняет нижний слот на «Голосовать» (случайный тап не решает).
  const needsConfirm = poll.multiple || !poll.revote;
  const readyToVote =
    !disabled && canVoteNow && !vote.isPending && needsConfirm && selected.length > 0;
  const resultsAllowed = poll.resultsVisible || closedNow;
  const canOpenVoters = !poll.anonymous && poll.totalVoters > 0 && resultsAllowed;

  const accentText = mine ? 'text-bubble-out-accent' : 'text-info';
  const ringClass = mine ? 'ring-bubble-out' : 'ring-bubble-in';

  function toggleOption(optionId: string): void {
    if (disabled || !canVoteNow || vote.isPending) return;
    if (!needsConfirm) {
      vote.mutate({ messageId: message.id, optionIds: [optionId] });
      return;
    }
    if (!poll.multiple) {
      setSelected((current) => (current.includes(optionId) ? [] : [optionId]));
      return;
    }
    setSelected((current) =>
      current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId],
    );
  }

  function submitVote(): void {
    if (selected.length === 0 || disabled || !canVoteNow || vote.isPending) return;
    vote.mutate({ messageId: message.id, optionIds: selected });
  }

  const subtitleLabel = closedNow
    ? ui.chat.poll.closed
    : poll.anonymous
      ? ui.chat.poll.anonymousNote
      : ui.chat.poll.pollLabel;

  const footerLabel =
    poll.totalVoters === 0
      ? ui.chat.poll.noVotes
      : showResults
        ? poll.anonymous
          ? ui.chat.poll.votes(poll.totalVoters)
          : ui.chat.poll.viewVotes(poll.totalVoters)
        : canOpenVoters
          ? `${ui.chat.poll.votes(poll.totalVoters)} ›`
          : ui.chat.poll.votes(poll.totalVoters);

  return (
    <div
      className={cn('flex w-full max-w-[17cm] flex-col gap-1', disabled && 'pointer-events-none')}
      role="group"
      aria-label={poll.question}
    >
      {/* Шапка: вопрос + меню «⋯» + лаконичный подзаголовок со стопкой аватаров */}
      <div className="flex items-start justify-between gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="text-[15px] leading-snug font-semibold wrap-break-word">
            {poll.question}
          </div>
          <div className={cn('mt-0.5 flex flex-wrap items-center gap-2 text-xs', accentText)}>
            <span className="inline-flex items-center gap-1 opacity-90">
              {poll.anonymous ? (
                <Lock className="size-[0.6rem] shrink-0" strokeWidth={2.2} aria-hidden />
              ) : null}
              <span>{subtitleLabel}</span>
            </span>
            {!poll.anonymous && poll.recentVoters.length > 0 ? (
              <PollVoterFaces users={poll.recentVoters} size="md" ringClass={ringClass} />
            ) : null}
            {!closedNow && poll.closesAt ? (
              <span className="inline-flex items-center gap-1 opacity-85">
                <span aria-hidden>·</span>
                <Clock className="size-[0.6rem] shrink-0" strokeWidth={2.2} aria-hidden />
                <span>{ui.chat.poll.closesAt(formatDateTimeShort(poll.closesAt))}</span>
              </span>
            ) : null}
          </div>
        </div>
        <PollCardMenu
          conversationId={message.conversationId}
          messageId={message.id}
          poll={poll}
          closedNow={closedNow}
          disabled={disabled || pending}
          onClose={() => setCloseOpen(true)}
          onExport={() => exportFile.mutate({ messageId: message.id })}
          exportPending={exportFile.isPending}
        />
      </div>

      {/* Варианты: до голоса — чистый выбор; после голоса/закрытия — результаты */}
      {showResults ? (
        <div className="mt-1.5 flex flex-col gap-1" role="list" aria-label={ui.chat.poll.options}>
          {poll.options.map((option) => {
            const percent =
              poll.totalVoters > 0 ? Math.round((option.votes / poll.totalVoters) * 100) : 0;
            return (
              <PollOptionResult
                key={option.id}
                option={option}
                percent={percent}
                multiple={poll.multiple}
                anonymous={poll.anonymous}
                mine={mine}
              />
            );
          })}
        </div>
      ) : (
        <div
          className="mt-1.5 flex flex-col gap-0.5"
          role={poll.multiple ? 'group' : 'radiogroup'}
          aria-label={ui.chat.poll.options}
        >
          {poll.options.map((option) => (
            <PollOptionChoice
              key={option.id}
              text={option.text}
              selected={needsConfirm ? selected.includes(option.id) : option.mine}
              multiple={poll.multiple}
              canPress={!disabled && canVoteNow && !vote.isPending}
              mine={mine}
              onSelect={() => toggleOption(option.id)}
            />
          ))}
        </div>
      )}

      {canAddOption ? (
        <PollAddOptionAction
          conversationId={message.conversationId}
          messageId={message.id}
          options={poll.options}
          showResults={showResults}
          mine={mine}
          disabled={disabled}
        />
      ) : null}

      {/* Единый фиксированный нижний слот по центру (Δh = 0px, без разделителя):
          при отметке вариантов «2 голоса ›» плавно сменяется чистым «Голосовать». */}
      <div className="mt-1 flex justify-center">
        {readyToVote ? (
          <button
            type="button"
            onClick={submitVote}
            className={cn(
              'inline-flex h-[1.4rem] cursor-pointer items-center justify-center rounded-lg px-3 text-[13px] font-medium transition-colors hover:bg-current/10',
              accentText,
            )}
          >
            {ui.chat.poll.vote}
          </button>
        ) : canOpenVoters ? (
          <button
            type="button"
            onClick={() => setVotersOpen(true)}
            disabled={disabled}
            className={cn(
              'inline-flex h-[1.4rem] cursor-pointer items-center justify-center rounded-lg px-3 text-[13px] font-medium transition-colors hover:bg-current/10 disabled:cursor-default disabled:opacity-50',
              accentText,
            )}
          >
            {footerLabel}
          </button>
        ) : (
          <span className="inline-flex h-[1.4rem] items-center justify-center px-3 text-[13px] text-current/65">
            {footerLabel}
          </span>
        )}
      </div>

      <PollVotersDialog
        conversationId={message.conversationId}
        messageId={message.id}
        question={poll.question}
        options={poll.options}
        totalVoters={poll.totalVoters}
        membersCount={poll.membersCount}
        anonymous={poll.anonymous}
        resultsVisible={resultsAllowed}
        canExport={poll.canExport}
        exportPending={exportFile.isPending}
        onExport={() => exportFile.mutate({ messageId: message.id })}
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
