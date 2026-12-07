import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type ExecuteFolderActionBody,
  type ExecuteFolderActionResponse,
  type FolderAvailableAction,
  type FolderAvailableActionsResponse,
  type ProjectStructureResponse,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../../shared/api-client.js';
import { toastApiError } from '../../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../../shared/api/projects-list.js';
import { invalidateAllTasksNow } from '../../../../shared/api/task-invalidate.js';

/**
 * API-хуки действий типа папки без смены статуса (#865, ADR-0042):
 * - `useFolderActions` — ленивая загрузка доступных пользователю действий
 *   папки (только при открытии панели свойств или контекстного меню).
 * - `useExecuteFolderAction` — выполнение действия с мгновенным обновлением
 *   папки в кэше структуры и инвалидацией списка папок, истории и задач.
 */
export function useFolderActions(
  projectId: string | null | undefined,
  nodeId: string | null | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: projectsKeys.nodeActions(projectId ?? '', nodeId ?? ''),
    queryFn: async () => {
      const res = await api<FolderAvailableActionsResponse>(
        `/projects/${projectId}/nodes/${nodeId}/actions`,
      );
      return res.actions;
    },
    enabled: Boolean(enabled && projectId && nodeId),
    staleTime: 10_000,
  });
}

export function useExecuteFolderAction(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      nodeId: string;
      action: FolderAvailableAction;
      body: ExecuteFolderActionBody;
      idempotencyKey?: string;
    }) =>
      api<ExecuteFolderActionResponse>(
        `/projects/${projectId}/nodes/${vars.nodeId}/actions/${vars.action.id}/execute`,
        {
          method: 'POST',
          body: vars.body,
          ...(vars.idempotencyKey ? { headers: { 'Idempotency-Key': vars.idempotencyKey } } : {}),
        },
      ),
    onSuccess: (res, vars) => {
      // Мгновенно подкладываем свежую папку с обновлёнными показателями в кэш структуры.
      queryClient.setQueryData<ProjectStructureResponse>(
        projectsKeys.structure(projectId),
        (prev) =>
          prev
            ? {
                ...prev,
                nodes: prev.nodes.map((n) =>
                  n.id === res.node.id ? { ...n, ...res.node, rollup: n.rollup } : n,
                ),
              }
            : prev,
      );
      const count = res.createdTaskIds.length;
      toast.success(
        count > 0
          ? ui.nodeKinds.actions.executedWithTasksToast
              .replace('{name}', vars.action.name)
              .replace('{count}', String(count))
          : ui.nodeKinds.actions.executedToast.replace('{name}', vars.action.name),
      );
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structure(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.folders(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.history(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.nodeActionsAll(projectId) });
      if (count > 0) invalidateAllTasksNow(queryClient);
    },
    onError: (error) => {
      toastApiError(error);
    },
  });
}
