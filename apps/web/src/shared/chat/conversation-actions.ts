import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ConversationListItem,
  ConversationUpdateBody,
  TaskResult,
  TaskResultCreateBody,
  ThreadWatchResult,
} from '@nodus/contracts';
import { stripMentionTokens, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../api-client.js';
import { openTaskCreate } from '../tasks/task-create-store.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { cachedConversation } from './chat-queries.js';
import { chatKeys } from './chat-keys.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import { messageTaskDescription } from './message-task-description.js';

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
    onSuccess: () => {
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
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.threadStates(conversationId) });
      void invalidateConversationLists(queryClient);
    },
  });
}

/** Поток Б: «Создать задачу» из сообщения чата (#252, #432 Р10, #863) —
 *  ВСЕГДА окно создания, не мгновенное создание: человек видит тип, название,
 *  описание, исполнителя и срок. Первая строка — название, описание — шапка
 *  «Задача создана на основе сообщения», цитата и ссылка на сообщение
 *  (связка живёт в карточке задачи). Источник — id сообщения: сервер
 *  проверяет доступ и дедуплицирует (одна задача на сообщение у постановщика,
 *  #37). Проект канала подставляется из контекста; чат задачи и личный —
 *  без проекта (место решает окно, #665).
 */
export function useMessageToTask() {
  const queryClient = useQueryClient();
  return (message: Pick<ChatMessage, 'id' | 'text' | 'conversationId' | 'threadRootId'>) => {
    const text = stripMentionTokens(message.text).trim();
    const firstLine = text.split('\n')[0]?.trim() ?? '';
    const conversation = cachedConversation(queryClient, message.conversationId);
    openTaskCreate({
      title: (firstLine || ui.chat.toTaskUntitled).slice(0, 200),
      description: messageTaskDescription(message, text, conversation?.type),
      sourceMessageId: message.id,
      contextLabel: ui.taskCreate.contextFromMessage,
      ...(conversation?.project ? { projectId: conversation.project.id } : {}),
    });
  };
}

/** «Отметить как результат» (#252): сообщение чата задачи — новая ревизия
 *  результата (текст + ссылка на сообщение); права — на сервере. */
export function useMarkMessageAsResult() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskId,
      message,
    }: {
      taskId: string;
      message: Pick<ChatMessage, 'id' | 'text'>;
    }) =>
      api<TaskResult>(`/tasks/${taskId}/results`, {
        method: 'POST',
        body: {
          text: stripMentionTokens(message.text).trim().slice(0, 5000),
          messageIds: [message.id],
        } satisfies TaskResultCreateBody,
      }),
    onSuccess: () => toast.success(ui.chat.markResultDone),
    onError: () => toast.error(ui.common.saveError),
    onSettled: (_data, _error, vars) => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(vars.taskId) });
    },
  });
}
