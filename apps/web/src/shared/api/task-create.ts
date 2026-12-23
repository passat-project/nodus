import { useMutation, useQueryClient } from '@tanstack/react-query';
import { NO_PROJECT_SPACE_ID, type CreateTaskBody, type TaskListItem } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isDomainMocked } from './api-mock-config.js';
import { withEmptyNumberConfirm } from '../custom-fields/number-confirm.js';
import { chatKeys } from '../chat/chat-keys.js';
import { invalidateProjectSpaceAll } from '../chat/conversation-list-invalidation.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { projectsKeys } from './projects-list.js';
import { invalidateNow, invalidateParentTaskGates, markStale } from './task-invalidate.js';
import { tasksKeys } from './tasks-keys.js';
import { userRelationsKeys } from './user-relations.js';

/** Создание задачи (канбан-плюсик колонки и экспресс-форма). Доски и
 *  счётчики инвалидируются сразу: новая задача появляется без перезагрузки. */
export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    // Номер «при создании» с пустым полем (#630): окно «Выдать так /
    // Вернуться» и повтор с подтверждением — задача создаётся один раз.
    mutationFn: (body: CreateTaskBody) =>
      withEmptyNumberConfirm((confirmed) =>
        api<TaskListItem>('/tasks', {
          method: 'POST',
          body: confirmed ? { ...body, confirmEmptyNumberParts: true } : body,
        }),
      ),
    onSuccess: (created, body) => {
      // В мок-режиме или при отключённом WS событие `chat.conversation_created` не придёт —
      // сразу обновляем витрину пространства. При живом WS НЕ вызываем `invalidateNow` здесь,
      // чтобы не опередить outbox `TaskCreatedChatHandler` и не погасить WS-эхо в `echo-batcher` (#1585).
      if (isDomainMocked('chat') || !useSocketStatusStore.getState().connected) {
        const spaceId = created.project?.id ?? body.projectId ?? NO_PROJECT_SPACE_ID;
        void invalidateNow(queryClient, chatKeys.projectsLists());
        invalidateProjectSpaceAll(queryClient, spaceId);
      }
    },
    onSettled: (_data, _error, body) => {
      void queryClient.invalidateQueries({ queryKey: tasksKeys.counters() });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.kanbanAll() });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.stages() });
      // Вкладка «Задачи» карточки сотрудника (#1036): свой срез
      // `['tasks','assignee',<id>]` не входил в ветку журнала — созданная из
      // карточки задачи не появлялась в журнале и счётчике до перезахода.
      void queryClient.invalidateQueries({ queryKey: userRelationsKeys.tasksAll() });
      void markStale(queryClient, projectsKeys.externalTaskMembersAll());
      void markStale(queryClient, projectsKeys.membersAll());
      // Подзадача из быстрого входа (#432, #1441): карточка, гейты и колонка
      // родителя обновляются сразу после ответа.
      if (body.parentId) {
        invalidateParentTaskGates(queryClient, body.parentId);
      }
    },
  });
}
