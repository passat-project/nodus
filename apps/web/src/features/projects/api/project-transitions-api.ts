import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ExecuteActionBody,
  ExecuteProjectActionResult,
  ExecuteProjectTransitionResult,
  ExecuteTransitionBody,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { withEmptyNumberConfirm } from '../../../shared/custom-fields/number-confirm.js';
import { replaceInJournal } from './project-mutation-helpers.js';

/** Доступные кнопки-переходы маршрута проекта (#856).
 *  Для архивного проекта `enabled = false` (сервер всё равно вернёт `[]`). */
export function useProjectTransitions(projectId: string, enabled = true) {
  return useQuery({
    queryKey: projectsKeys.transitions(projectId),
    queryFn: () => api<WorkflowTransition[]>(`/projects/${projectId}/transitions`),
    enabled: Boolean(projectId) && enabled,
  });
}

/** Доступные действия маршрута проекта без смены статуса (#856). */
export function useProjectActions(projectId: string, enabled = true) {
  return useQuery({
    queryKey: projectsKeys.actions(projectId),
    queryFn: () => api<WorkflowAction[]>(`/projects/${projectId}/actions`),
    enabled: Boolean(projectId) && enabled,
  });
}

/** Выполнение перехода проекта (#856): пессимистично (статус, шаги, автономера и
 *  формулы пересчитываются на сервере); поддерживает подтверждение пустых частей номера. */
export function useExecuteProjectTransition(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { transition: WorkflowTransition; body: ExecuteTransitionBody }) =>
      withEmptyNumberConfirm((confirmed) =>
        api<ExecuteProjectTransitionResult>(
          `/projects/${projectId}/transitions/${vars.transition.id}`,
          {
            method: 'POST',
            body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
          },
        ),
      ),
    onSuccess: (result) => {
      queryClient.setQueryData(projectsKeys.detail(projectId), result.project);
      replaceInJournal(queryClient, projectId, result.project);
      void queryClient.invalidateQueries({ queryKey: projectsKeys.transitions(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.actions(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.history(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.journals() });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.groupsPrefix() });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structure(projectId) });
      toast.success(ui.projects.transitionDone);
    },
    onError: (error) => {
      toastApiError(error);
    },
  });
}

/** Нажатие действия маршрута проекта без смены статуса (#856). */
export function usePressProjectAction(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { action: WorkflowAction; body: ExecuteActionBody }) =>
      api<ExecuteProjectActionResult>(`/projects/${projectId}/actions/${vars.action.id}/press`, {
        method: 'POST',
        body: vars.body,
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(projectsKeys.detail(projectId), result.project);
      replaceInJournal(queryClient, projectId, result.project);
      void queryClient.invalidateQueries({ queryKey: projectsKeys.transitions(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.actions(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.history(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.journals() });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structure(projectId) });
      toast.success(ui.projects.actionDone);
    },
    onError: (error) => {
      toastApiError(error);
    },
  });
}
