import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  type CreateTaskBody,
  type TaskBranch,
  type TaskDetail,
  type TaskListItem,
  type TaskStage,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';
import { withEmptyNumberConfirm } from '../custom-fields/number-confirm.js';
import { chatKeys } from '../chat/chat-keys.js';
import { invalidateProjectSpaceAll } from '../chat/conversation-list-invalidation.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { projectsKeys } from './projects-list.js';
import { invalidateNow, invalidateParentTaskGates, markStale } from './task-invalidate.js';
import {
  appendTempSubtaskToBranch,
  appendTempSubtaskToDetail,
  branchNodeFromCreated,
  buildTempBranchNode,
  buildTempSubtaskItem,
  initialStageFromCache,
  removeTempSubtaskFromBranch,
  removeTempSubtaskFromDetail,
  replaceTempSubtaskInBranch,
  replaceTempSubtaskInDetail,
  TEMP_TASK_PREFIX,
} from './task-subtask-optimistic.js';
import { tasksKeys } from './tasks-keys.js';
import { userRelationsKeys } from './user-relations.js';

/** Ключ мутации создания задачи — отслеживает серию параллельных созданий подзадач (#1892). */
const CREATE_TASK_MUTATION_KEY = ['tasks', 'create'] as const;

interface CreateTaskContext {
  tempId?: string;
  parentId?: string;
}

/** Создание задачи (канбан-плюсик колонки, быстрые подзадачи и экспресс-форма).
 *  Для подзадач (`body.parentId`) выполняется оптимистичная вставка (I4, #1892):
 *  строка появляется в дереве ветки и карточке родителя за 0 мс, после `201`
 *  мгновенно заменяется реальным номером, а при ошибке точечно откатывается. */
export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation<TaskListItem, Error, CreateTaskBody, CreateTaskContext>({
    mutationKey: CREATE_TASK_MUTATION_KEY,
    // Номер «при создании» с пустым полем (#630): окно «Выдать так /
    // Вернуться» и повтор с подтверждением — задача создаётся один раз.
    mutationFn: (body: CreateTaskBody) =>
      withEmptyNumberConfirm((confirmed) =>
        api<TaskListItem>('/tasks', {
          method: 'POST',
          body: confirmed ? { ...body, confirmEmptyNumberParts: true } : body,
        }),
      ),
    onMutate: async (body) => {
      if (!body.parentId) return {};
      const parentId = body.parentId;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(parentId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.branchAll() }),
      ]);
      const tempId = `${TEMP_TASK_PREFIX}${crypto.randomUUID()}`;
      const stages = queryClient.getQueryData<TaskStage[]>(tasksKeys.stages());
      const initialStage = initialStageFromCache(stages);
      const title = body.title?.trim() || '…';
      const tempBranchNode = buildTempBranchNode(tempId, title, initialStage);

      queryClient.setQueriesData<TaskBranch>({ queryKey: tasksKeys.branchAll() }, (branch) =>
        appendTempSubtaskToBranch(branch, parentId, tempBranchNode),
      );
      const parentDetail = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(parentId));
      if (parentDetail) {
        const tempItem = buildTempSubtaskItem(
          tempId,
          parentDetail,
          title,
          initialStage,
          useAuthStore.getState().user,
        );
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(parentId), (current) =>
          appendTempSubtaskToDetail(current, tempItem),
        );
      }
      return { tempId, parentId };
    },
    onSuccess: (created, body, context) => {
      if (context?.tempId && context.parentId) {
        const realNode = branchNodeFromCreated(created);
        queryClient.setQueriesData<TaskBranch>({ queryKey: tasksKeys.branchAll() }, (branch) =>
          replaceTempSubtaskInBranch(branch, context.tempId!, realNode),
        );
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(context.parentId), (current) =>
          replaceTempSubtaskInDetail(current, context.tempId!, created),
        );
      }
      // В мок-режиме или при отключённом WS событие `chat.conversation_created` не придёт —
      // сразу обновляем витрину пространства. При живом WS НЕ вызываем `invalidateNow` здесь,
      // чтобы не опередить outbox `TaskCreatedChatHandler` и не погасить WS-эхо в `echo-batcher` (#1585).
      if (isDomainMocked('chat') || !useSocketStatusStore.getState().connected) {
        const spaceId = created.project?.id ?? body.projectId ?? NO_PROJECT_SPACE_ID;
        void invalidateNow(queryClient, chatKeys.projectsLists());
        invalidateProjectSpaceAll(queryClient, spaceId);
      }
    },
    onError: (_error, _body, context) => {
      if (!context?.tempId || !context.parentId) return;
      queryClient.setQueriesData<TaskBranch>({ queryKey: tasksKeys.branchAll() }, (branch) =>
        removeTempSubtaskFromBranch(branch, context.tempId!),
      );
      queryClient.setQueryData<TaskDetail>(tasksKeys.detail(context.parentId), (current) =>
        removeTempSubtaskFromDetail(current, context.tempId!),
      );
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
      // Подзадача из быстрого входа (#432, #1441, #1892): при серии быстрых созданий
      // финальную сверку родителя и ветки запускаем на последней завершившейся мутации,
      // чтобы промежуточный GET не стёр соседний оптимистичный temp-узел.
      if (body.parentId && queryClient.isMutating({ mutationKey: CREATE_TASK_MUTATION_KEY }) <= 1) {
        invalidateParentTaskGates(queryClient, body.parentId);
      }
    },
  });
}
