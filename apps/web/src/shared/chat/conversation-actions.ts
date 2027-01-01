import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ConversationListItem,
  ConversationUpdateBody,
  TaskDetail,
  TaskResult,
  TaskResultCreateBody,
  ThreadWatchResult,
} from '@nodus/contracts';
import {
  ErrorCode,
  NO_PROJECT_SPACE_ID,
  errorMessages,
  stripMentionTokens,
  stripRichTextKeepLines,
  ui,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../api-client.js';
import { fetchTaskDetail } from '../api/task-detail.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { openTaskCreate } from '../tasks/task-create-store.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { cachedConversation } from './chat-queries.js';
import { chatKeys } from './chat-keys.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import { affectedProjectSpaceIds, conversationRowKeys } from './conversation-rows.js';
import { clearThreadUnwatched, markThreadUnwatched } from './deleted-messages-state.js';
import { messageTaskDescription } from './message-task-description.js';
import { chatMessageUrl } from './messenger-nav.js';

/** Мутации беседы вне отправки: состояние беседы, «Следить» за тредом,
 *  сообщение → задача / результат задачи (#252). */

/** Состояние беседы из контекстного меню и профиля чата (ПКМ, реф Битрикс24;
 *  ревизия #211 05.10 — кнопка «Звук» в панели-профиле): закрепить / звук /
 *  «посмотреть позже» / скрыть. Оптимистично не работаем: список дешёвый,
 *  инвалидация мгновенная (I4 держим серверным ответом < 100 мс). */
export function useUpdateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ConversationUpdateBody }) =>
      api<ConversationListItem>(`/chat/conversations/${id}`, { method: 'PATCH', body }),
    onSuccess: (updated, vars) => {
      queryClient.setQueryData(chatKeys.conversation(vars.id), updated);
      for (const key of conversationRowKeys(queryClient, vars.id)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      if (updated.project?.id || updated.type === 'task' || updated.type === 'letter') {
        for (const spaceId of affectedProjectSpaceIds(queryClient, vars.id, updated)) {
          void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(spaceId) });
          void queryClient.invalidateQueries({ queryKey: chatKeys.projectSpaceSummary(spaceId) });
          void queryClient.invalidateQueries({
            queryKey: chatKeys.projectConversationsPrefix(spaceId),
          });
          if (spaceId !== NO_PROJECT_SPACE_ID && updated.type === 'project_node') {
            void queryClient.invalidateQueries({
              queryKey: chatKeys.projectNodesSummary(spaceId),
            });
          }
        }
      }
      void invalidateConversationLists(queryClient);
    },
    onError: (error, vars) => {
      const code = error instanceof ApiError ? (error.code as ErrorCode) : undefined;
      toast.error((code && errorMessages[code]) || ui.common.saveError);
      for (const key of conversationRowKeys(queryClient, vars.id)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      void invalidateConversationLists(queryClient);
    },
  });
}

/** Кнопка «Следить/Перестать» в шапке окна треда (toggle, идемпотентный). */
export function useWatchThread(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (threadRootId: string) =>
      api<ThreadWatchResult>(
        `/chat/conversations/${conversationId}/threads/${threadRootId}/watch`,
        { method: 'POST' },
      ),
    onSuccess: (result, threadRootId) => {
      // После снятия «Следить» защищаем откат превью/активности канала от залипания в кэше (#1955).
      if (result.watching) clearThreadUnwatched(conversationId, threadRootId);
      else markThreadUnwatched(conversationId, threadRootId);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
      void invalidateNow(queryClient, chatKeys.channelThreads(conversationId));
      void invalidateConversationLists(queryClient);
    },
  });
}

/** Проект для окна «Создать задачу»: канал проекта отдаёт его в строке беседы,
 *  чат задачи — только через деталь задачи (в `ConversationListItem.task`
 *  проекта нет). Деталь уже маскирует проект правами зрителя; нет доступа —
 *  окно откроется без проекта. */
async function projectIdOfConversation(
  queryClient: QueryClient,
  conversation: ConversationListItem | undefined,
): Promise<string | undefined> {
  if (conversation?.project) return conversation.project.id;
  if (conversation?.type !== 'task' || !conversation.task) return undefined;
  const taskId = conversation.task.id;
  const cached = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
  if (cached) return cached.project?.id;
  try {
    const detail = await queryClient.fetchQuery({
      queryKey: tasksKeys.detail(taskId),
      queryFn: () => fetchTaskDetail(taskId),
      staleTime: 45_000,
      retry: false,
    });
    return detail.project?.id;
  } catch {
    return undefined;
  }
}

/** Поток Б: «Создать задачу» из сообщения чата (#252, #432 Р10, #863) —
 *  ВСЕГДА окно создания, не мгновенное создание: человек видит тип, название,
 *  описание, исполнителя и срок. Первая строка — название, описание — шапка
 *  «Задача создана на основе сообщения», цитата и ссылка на сообщение
 *  (связка живёт в карточке задачи). Источник — id сообщения: сервер
 *  проверяет доступ и дедуплицирует (одна задача на сообщение у постановщика,
 *  #37). Проект — из канала проекта или из задачи (деталь), личный чат — без
 *  проекта (#665).
 */
export function useMessageToTask() {
  const queryClient = useQueryClient();
  return async (
    message: Pick<ChatMessage, 'id' | 'text' | 'conversationId' | 'threadRootId'> &
      Partial<Pick<ChatMessage, 'textFormat'>>,
  ) => {
    const text =
      message.textFormat === 'markdown'
        ? stripRichTextKeepLines(message.text)
        : stripMentionTokens(message.text).trim();
    // Название задачи всегда однострочный plain-текст без Markdown и экранирующих слэшей (#1699).
    const firstLine = text.split('\n')[0]?.trim() ?? '';
    const conversation = cachedConversation(queryClient, message.conversationId);
    const projectId = await projectIdOfConversation(queryClient, conversation);
    const sourceMessageUrl = `${window.location.origin}${chatMessageUrl(
      message.conversationId,
      message.id,
      { type: conversation?.type, threadRootId: message.threadRootId },
    )}`;
    openTaskCreate({
      title: (firstLine || ui.chat.toTaskUntitled).slice(0, 200),
      description: messageTaskDescription(text, sourceMessageUrl),
      sourceMessageId: message.id,
      source: { kind: 'message', url: sourceMessageUrl },
      contextLabel: ui.taskCreate.contextFromMessage,
      ...(projectId ? { projectId } : {}),
    });
  };
}

/** «Отметить как результат» (#252, #1848, #2090): создаёт новую запись
 *  результата с текстом сообщения и ссылкой `messageIds` (для перехода к
 *  сообщению и его вложений), чтобы итог сразу отображался готовым в окне
 *  завершения задачи; права проверяет сервер. */
export function useMarkMessageAsResult() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      message,
    }: {
      taskId: string;
      message: Pick<ChatMessage, 'id' | 'text'> & Partial<Pick<ChatMessage, 'textFormat'>>;
    }) =>
      api<TaskResult>(`/tasks/${taskId}/results`, {
        method: 'POST',
        body: {
          text: message.text.trim().slice(0, 5000),
          messageIds: [message.id],
        } satisfies TaskResultCreateBody,
      }),
    onSuccess: () => toast.success(ui.chat.markResultDone),
    onError: () => toast.error(ui.common.saveError),
    onSettled: (_data, _error, vars) => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(vars.taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.results(vars.taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(vars.taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(vars.taskId) });
    },
  });
}
