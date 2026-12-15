import type { ChatMessage, PollEditBody, PollVotersResult } from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api, apiBlob, ApiError } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { invalidateChatConversationMutation } from './conversation-list-invalidation.js';
import { mapMessage, restoreSnapshot, snapshotMessages } from './message-cache.js';

/** Ключ кэша «кто голосовал» — один для аватаров карточки и окна (#1121). */
function pollVotersKey(conversationId: string, messageId: string) {
  return [...chatKeys.all, 'poll-voters', conversationId, messageId] as const;
}

/** Текст ошибки опроса: серверный CHAT_POLL_* понятнее общего тоста. */
export function pollErrorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const mapped = errorMessages[error.code as ErrorCode];
    if (mapped) return mapped;
  }
  return fallback;
}

/** Сбросить кэш «кто голосовал» (голоса/закрытие/правка/автозакрытие). */
export function invalidatePollVoters(
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
): void {
  void queryClient.invalidateQueries({ queryKey: pollVotersKey(conversationId, messageId) });
}

/** Прогноз голоса (#1121): мгновенно пересчитать счётчики и «мой голос».
 *  Одиночный выбор — замена прежнего; множественный — разница наборов. */
export function predictPollVote(message: ChatMessage, optionIds: string[]): ChatMessage {
  const poll = message.poll;
  if (!poll) return message;
  const next = new Set(optionIds);
  const prev = new Set(poll.myOptionIds);
  const options = poll.options.map((option) => {
    let votes = option.votes;
    if (prev.has(option.id) && !next.has(option.id)) votes = Math.max(0, votes - 1);
    if (!prev.has(option.id) && next.has(option.id)) votes += 1;
    return { ...option, votes, mine: next.has(option.id) };
  });
  const wasVoted = prev.size > 0;
  const totalVoters = wasVoted ? poll.totalVoters : poll.totalVoters + 1;
  const totalVotes = options.reduce((sum, option) => sum + option.votes, 0);
  return {
    ...message,
    poll: {
      ...poll,
      options,
      myOptionIds: optionIds,
      totalVoters,
      totalVotes,
      // После голоса распределение открывается зрителю (I8), правка вопроса
      // закрыта; переголосование — по настройке.
      resultsVisible: true,
      canVote: poll.revote,
      canEdit: false,
    },
  };
}

export interface PollVoteVars {
  messageId: string;
  optionIds: string[];
}

/** Голос/переголосование: оптимистично, откат по ошибке (I4). */
export function usePollVote(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: PollVoteVars) =>
      api<ChatMessage>(
        `/chat/conversations/${conversationId}/messages/${vars.messageId}/poll/vote`,
        { method: 'POST', body: { optionIds: vars.optionIds } },
      ),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: chatKeys.messages(conversationId) });
      const snapshot = snapshotMessages(qc, conversationId);
      mapMessage(qc, conversationId, vars.messageId, (message) =>
        predictPollVote(message, vars.optionIds),
      );
      return { snapshot };
    },
    onError: (error, _vars, context) => {
      if (context) restoreSnapshot(qc, context.snapshot);
      toast.error(pollErrorText(error, ui.chat.poll.voteError));
    },
    onSuccess: (server, vars) => {
      mapMessage(qc, conversationId, vars.messageId, () => server);
    },
    onSettled: (_data, _error, vars) => {
      void qc.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
      void qc.invalidateQueries({ queryKey: pollVotersKey(conversationId, vars.messageId) });
    },
  });
}

/** Прогноз отмены своего голоса (#1121): убрать выборы зрителя из счётчиков,
 *  распределение снова скрыть (автор/админ/закрытый — оставить). */
export function predictPollWithdraw(message: ChatMessage): ChatMessage {
  const poll = message.poll;
  if (!poll) return message;
  const mine = new Set(poll.myOptionIds);
  const options = poll.options.map((option) => ({
    ...option,
    votes: mine.has(option.id) ? Math.max(0, option.votes - 1) : option.votes,
    mine: false,
  }));
  const totalVoters = Math.max(0, poll.totalVoters - (mine.size > 0 ? 1 : 0));
  const totalVotes = options.reduce((sum, option) => sum + option.votes, 0);
  const resultsVisible = poll.closed || poll.canClose || poll.canExport;
  return {
    ...message,
    poll: {
      ...poll,
      options,
      myOptionIds: [],
      totalVoters,
      totalVotes,
      resultsVisible,
      canVote: true,
    },
  };
}

/** Свой вариант ответа: сразу в опрос, серверная версия — истина. */
export function usePollAddOption(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { messageId: string; text: string }) =>
      api<ChatMessage>(
        `/chat/conversations/${conversationId}/messages/${vars.messageId}/poll/options`,
        { method: 'POST', body: { text: vars.text } },
      ),
    onError: (error) => toast.error(pollErrorText(error, ui.chat.poll.addOptionError)),
    onSuccess: (server, vars) => {
      mapMessage(qc, conversationId, vars.messageId, () => server);
      toast.success(ui.chat.poll.addOptionAdded);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
    },
  });
}

/** Отмена своего голоса: оптимистично, откат по ошибке. */
export function usePollWithdraw(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { messageId: string }) =>
      api<ChatMessage>(
        `/chat/conversations/${conversationId}/messages/${vars.messageId}/poll/vote`,
        { method: 'DELETE' },
      ),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: chatKeys.messages(conversationId) });
      const snapshot = snapshotMessages(qc, conversationId);
      mapMessage(qc, conversationId, vars.messageId, (message) => predictPollWithdraw(message));
      return { snapshot };
    },
    onError: (error, _vars, context) => {
      if (context) restoreSnapshot(qc, context.snapshot);
      toast.error(pollErrorText(error, ui.chat.poll.withdrawError));
    },
    onSuccess: (server, vars) => {
      mapMessage(qc, conversationId, vars.messageId, () => server);
    },
    onSettled: (_data, _error, vars) => {
      void qc.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
      void qc.invalidateQueries({ queryKey: pollVotersKey(conversationId, vars.messageId) });
    },
  });
}

/** Досрочное закрытие: оптимистично «завершён», сервер — истина. */ export function usePollClose(
  conversationId: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { messageId: string }) =>
      api<ChatMessage>(
        `/chat/conversations/${conversationId}/messages/${vars.messageId}/poll/close`,
        { method: 'POST' },
      ),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: chatKeys.messages(conversationId) });
      const snapshot = snapshotMessages(qc, conversationId);
      const closedAt = new Date().toISOString();
      mapMessage(qc, conversationId, vars.messageId, (message) =>
        message.poll
          ? {
              ...message,
              poll: {
                ...message.poll,
                closed: true,
                closedAt,
                resultsVisible: true,
                canVote: false,
                canEdit: false,
              },
            }
          : message,
      );
      return { snapshot };
    },
    onError: (error, _vars, context) => {
      if (context) restoreSnapshot(qc, context.snapshot);
      toast.error(pollErrorText(error, ui.chat.poll.closeError));
    },
    onSuccess: (server, vars) => {
      mapMessage(qc, conversationId, vars.messageId, () => server);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
      invalidateChatConversationMutation(qc, conversationId);
    },
  });
}

/** Правка вопроса/вариантов до первого голоса (только автор). */
export function usePollEdit(conversationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { messageId: string; body: PollEditBody }) =>
      api<ChatMessage>(`/chat/conversations/${conversationId}/messages/${vars.messageId}/poll`, {
        method: 'PATCH',
        body: vars.body,
      }),
    onSuccess: (server, vars) => {
      mapMessage(qc, conversationId, vars.messageId, () => server);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
      void qc.invalidateQueries({ queryKey: chatKeys.pins(conversationId) });
      invalidateChatConversationMutation(qc, conversationId);
    },
  });
}

/** Кто голосовал — ленивый запрос при открытии окна. */
export function usePollVoters(conversationId: string, messageId: string, enabled: boolean) {
  return useQuery({
    queryKey: pollVotersKey(conversationId, messageId),
    queryFn: () =>
      api<PollVotersResult>(
        `/chat/conversations/${conversationId}/messages/${messageId}/poll/voters`,
      ),
    enabled,
    staleTime: 0,
  });
}

/** Скачать Excel-выгрузку: Blob → файл с именем из ответа. */
export function usePollExport(conversationId: string) {
  return useMutation({
    mutationFn: (vars: { messageId: string }) =>
      apiBlob(`/chat/conversations/${conversationId}/messages/${vars.messageId}/poll/export.xlsx`),
    onSuccess: ({ blob, fileName }) => {
      saveBlob(blob, fileName ?? `${ui.chat.poll.exportFilePrefix}.xlsx`);
    },
    onError: (error) => toast.error(pollErrorText(error, ui.chat.poll.exportError)),
  });
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
