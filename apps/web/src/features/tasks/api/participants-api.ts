import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  Paginated,
  TaskDetail,
  TaskListItem,
  TaskParticipantAddBody,
  UserListItem,
  UserRef,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import {
  applyServerTask,
  confirmTaskOverlay,
  publishTaskFace,
  restoreTaskOverlay,
} from '../../../shared/api/task-cache.js';
import { markStale } from '../../../shared/api/task-invalidate.js';
import { mapTaskInPages, tasksKeys } from '../../../shared/api/tasks-keys.js';
import { usersKeys } from '../../../shared/api/users-list.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import { fieldLockedText } from '../../../shared/forms/field-lock-ui.js';
import { secretProjectMembersText } from '../../../shared/tasks/secret-project-members.js';

/** Добавление участника + имя для отказа секретного проекта (#674) и оптимистичный UserRef (I4, #1968). */
type AddParticipantVars = TaskParticipantAddBody & {
  userName?: string;
  /** Клиентские данные сотрудника для мгновенного отображения до ответа сервера; в API не уходит. */
  user?: UserRef;
};

/** Смена ответственного + опциональный клиентский UserRef для оптимистичного обновления (I4, #1968). */
type SetAssigneeVars = {
  assigneeId: string;
  lockReason?: string;
  userName?: string;
  /** Клиентские данные сотрудника для мгновенного отображения до ответа сервера; в API не уходит. */
  user?: UserRef;
};

/** Подбирает `UserRef` из переданного объекта, кэша справочника людей или минимальной заглушки. */
function resolveOptimisticUser(
  queryClient: QueryClient,
  userId: string,
  user?: UserRef,
  userName?: string,
): UserRef {
  if (user) return user;
  const directory = queryClient.getQueryData<Paginated<UserListItem>>(usersKeys.all);
  const found = directory?.items.find((entry) => entry.id === userId);
  if (found) {
    return {
      id: found.id,
      displayName: found.displayName,
      avatarUrl: found.avatarUrl,
      status: found.status,
    };
  }
  return { id: userId, displayName: userName ?? '', avatarUrl: null };
}

/** Состав задачи поменялся: деталь — ответом сервера, доски/списки и чат
 *  задачи (состав беседы = участники, #252) — инвалидацией. */
function useSettle(taskId: string) {
  const queryClient = useQueryClient();
  return (detail?: TaskDetail | null) => {
    if (detail) queryClient.setQueryData(tasksKeys.detail(taskId), detail);
    void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
    // Смена участников/ответственного меняет условия кнопок переходов, действий и историю (#1452).
    void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
    void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
    void queryClient.invalidateQueries({ queryKey: tasksKeys.history(taskId) });
    queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
    void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
    void queryClient.invalidateQueries({ queryKey: tasksKeys.kanbanAll() });
    void queryClient.invalidateQueries({ queryKey: chatKeys.byTask(taskId) });
    void markStale(queryClient, projectsKeys.externalTaskMembersAll());
    void markStale(queryClient, projectsKeys.membersAll());
  };
}

/** Соисполнитель/наблюдатель (или смена роли участника) — оптимистично с откатом при ошибке (I4, #1968). */
export function useAddTaskParticipant(taskId: string) {
  const queryClient = useQueryClient();
  const settle = useSettle(taskId);
  return useMutation({
    mutationFn: (vars: AddParticipantVars) =>
      api<TaskDetail>(`/tasks/${taskId}/participants`, {
        method: 'POST',
        body: {
          userId: vars.userId,
          role: vars.role,
          ...(vars.lockReason ? { lockReason: vars.lockReason } : {}),
        },
      }),
    onMutate: async (vars) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.listPages() }),
      ]);
      const previous = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const previousPages = queryClient.getQueriesData<InfiniteData<Paginated<TaskListItem>>>({
        queryKey: tasksKeys.listPages(),
      });
      const person = resolveOptimisticUser(queryClient, vars.userId, vars.user, vars.userName);
      let nextParticipants: UserRef[] | undefined;
      let nextObservers: UserRef[] | undefined;
      if (previous) {
        const filteredParticipants = previous.participants.filter((p) => p.id !== vars.userId);
        const filteredObservers = previous.observers.filter((p) => p.id !== vars.userId);
        nextParticipants =
          vars.role === 'coexecutor' ? [...filteredParticipants, person] : filteredParticipants;
        nextObservers =
          vars.role === 'observer' ? [...filteredObservers, person] : filteredObservers;
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), {
          ...previous,
          participants: nextParticipants,
          observers: nextObservers,
        });
      }
      const overlayToken =
        nextParticipants && nextObservers
          ? publishTaskFace(taskId, { participants: nextParticipants, observers: nextObservers })
          : undefined;
      queryClient.setQueriesData<InfiniteData<Paginated<TaskListItem>>>(
        { queryKey: tasksKeys.listPages() },
        (old) =>
          mapTaskInPages(old, taskId, (task) => {
            const filteredParticipants = task.participants.filter((p) => p.id !== vars.userId);
            const filteredObservers = (task.observers ?? []).filter((p) => p.id !== vars.userId);
            return {
              ...task,
              participants:
                vars.role === 'coexecutor'
                  ? [...filteredParticipants, person]
                  : filteredParticipants,
              observers:
                vars.role === 'observer' ? [...filteredObservers, person] : filteredObservers,
            };
          }),
      );
      return { previous, previousPages, overlayToken };
    },
    onSuccess: (detail, _vars, context) => {
      confirmTaskOverlay(context?.overlayToken);
      settle(detail);
    },
    onError: (error, vars, context) => {
      if (context?.previous) queryClient.setQueryData(tasksKeys.detail(taskId), context.previous);
      for (const [key, data] of context?.previousPages ?? []) {
        queryClient.setQueryData(key, data);
      }
      restoreTaskOverlay(context?.overlayToken);
      // При параллельном сбое/404 перечитываем актуальное состояние карточки и журналов без F5 (#1968).
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
      toast.error(
        secretProjectMembersText(error, vars.userName ? [vars.userName] : []) ??
          fieldLockedText(error) ??
          ui.common.saveError,
      );
    },
  });
}

/** Снять участника (наблюдатель может снять себя; null — задача больше не видна) — оптимистично с откатом (I4, #1968). */
export function useRemoveTaskParticipant(taskId: string) {
  const queryClient = useQueryClient();
  const settle = useSettle(taskId);
  return useMutation({
    mutationFn: (vars: { userId: string; lockReason?: string }) =>
      api<TaskDetail | null>(
        `/tasks/${taskId}/participants/${vars.userId}${
          vars.lockReason ? `?lockReason=${encodeURIComponent(vars.lockReason)}` : ''
        }`,
        { method: 'DELETE' },
      ),
    onMutate: async (vars) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.listPages() }),
      ]);
      const previous = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const previousPages = queryClient.getQueriesData<InfiniteData<Paginated<TaskListItem>>>({
        queryKey: tasksKeys.listPages(),
      });
      let nextParticipants: UserRef[] | undefined;
      let nextObservers: UserRef[] | undefined;
      if (previous) {
        nextParticipants = previous.participants.filter((p) => p.id !== vars.userId);
        nextObservers = previous.observers.filter((p) => p.id !== vars.userId);
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), {
          ...previous,
          participants: nextParticipants,
          observers: nextObservers,
        });
      }
      const overlayToken =
        nextParticipants && nextObservers
          ? publishTaskFace(taskId, { participants: nextParticipants, observers: nextObservers })
          : undefined;
      queryClient.setQueriesData<InfiniteData<Paginated<TaskListItem>>>(
        { queryKey: tasksKeys.listPages() },
        (old) =>
          mapTaskInPages(old, taskId, (task) => ({
            ...task,
            participants: task.participants.filter((p) => p.id !== vars.userId),
            ...(task.observers
              ? { observers: task.observers.filter((p) => p.id !== vars.userId) }
              : {}),
          })),
      );
      return { previous, previousPages, overlayToken };
    },
    onSuccess: (detail, _vars, context) => {
      confirmTaskOverlay(context?.overlayToken);
      settle(detail);
    },
    onError: (error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(tasksKeys.detail(taskId), context.previous);
      for (const [key, data] of context?.previousPages ?? []) {
        queryClient.setQueryData(key, data);
      }
      restoreTaskOverlay(context?.overlayToken);
      // При параллельном сбое/404 перечитываем актуальное состояние карточки и журналов без F5 (#1968).
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
      toast.error(fieldLockedText(error) ?? ui.common.saveError);
    },
  });
}

/** Смена ответственного — оптимистично в карточке, журналах и канбане с откатом при ошибке (I4, #1968). */
export function useSetTaskAssignee(taskId: string) {
  const queryClient = useQueryClient();
  const settle = useSettle(taskId);
  return useMutation({
    mutationFn: (vars: SetAssigneeVars) =>
      api<TaskListItem>(`/tasks/${taskId}`, {
        method: 'PATCH',
        body: {
          assigneeId: vars.assigneeId,
          ...(vars.lockReason ? { lockReason: vars.lockReason } : {}),
        },
      }),
    onMutate: async (vars) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) }),
        queryClient.cancelQueries({ queryKey: tasksKeys.listPages() }),
      ]);
      const previous = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      const previousPages = queryClient.getQueriesData<InfiniteData<Paginated<TaskListItem>>>({
        queryKey: tasksKeys.listPages(),
      });
      const nextAssignee = resolveOptimisticUser(
        queryClient,
        vars.assigneeId,
        vars.user,
        vars.userName,
      );
      const overlayToken = publishTaskFace(taskId, { assignee: nextAssignee });
      if (previous) {
        queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), {
          ...previous,
          assignee: nextAssignee,
          // На сервере новый ответственный снимается из списков соисполнителей/наблюдателей.
          participants: previous.participants.filter((p) => p.id !== vars.assigneeId),
          observers: previous.observers.filter((p) => p.id !== vars.assigneeId),
        });
      }
      queryClient.setQueriesData<InfiniteData<Paginated<TaskListItem>>>(
        { queryKey: tasksKeys.listPages() },
        (old) =>
          mapTaskInPages(old, taskId, (task) => ({
            ...task,
            assignee: nextAssignee,
            participants: task.participants.filter((p) => p.id !== vars.assigneeId),
            ...(task.observers
              ? { observers: task.observers.filter((p) => p.id !== vars.assigneeId) }
              : {}),
          })),
      );
      return { previous, previousPages, overlayToken };
    },
    onSuccess: (server, _vars, context) => {
      applyServerTask(queryClient, server, context?.overlayToken);
      settle();
    },
    onError: (error, vars, context) => {
      if (context?.previous) queryClient.setQueryData(tasksKeys.detail(taskId), context.previous);
      for (const [key, data] of context?.previousPages ?? []) {
        queryClient.setQueryData(key, data);
      }
      restoreTaskOverlay(context?.overlayToken);
      // При параллельном сбое/404 перечитываем актуальное состояние карточки и журналов без F5 (#1968).
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
      toast.error(
        secretProjectMembersText(error, vars.userName ? [vars.userName] : []) ??
          fieldLockedText(error) ??
          ui.common.saveError,
      );
    },
  });
}
