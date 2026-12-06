import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ProjectDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { replaceInJournal } from './project-mutation-helpers.js';

/** Системная архивация завершённого проекта (#856): замораживает кнопки
 *  маршрута и создание задач, не меняя сам статус маршрута. */
export function useArchiveProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      api<ProjectDetail>(`/projects/${id}/archive`, { method: 'POST', body: {} }),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) });
      const previous = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      const now = new Date().toISOString();
      replaceInJournal(queryClient, id, { status: 'archived', archivedAt: now });
      if (previous) {
        queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), {
          ...previous,
          status: 'archived',
          archivedAt: now,
          access: {
            ...previous.access,
            canManage: false,
            canArchive: false,
            canUnarchive: true,
          },
        });
      }
      return { previous, id };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(projectsKeys.detail(context.id), context.previous);
      }
      toastApiError(error);
    },
    onSuccess: (project) => {
      queryClient.setQueryData(projectsKeys.detail(project.id), project);
      replaceInJournal(queryClient, project.id, project);
      toast.success(ui.projects.archivedDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.all });
    },
  });
}

/** Возврат проекта из системного архива (#856): сохраняет прежний статус
 *  маршрута и снимает заморозку с кнопок и структуры. */
export function useUnarchiveProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      api<ProjectDetail>(`/projects/${id}/unarchive`, { method: 'POST', body: {} }),
    onMutate: async ({ id }) => {
      await queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) });
      const previous = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      replaceInJournal(queryClient, id, { status: 'completed', archivedAt: null });
      if (previous) {
        queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), {
          ...previous,
          status: 'completed',
          archivedAt: null,
          access: {
            ...previous.access,
            canArchive: true,
            canUnarchive: false,
          },
        });
      }
      return { previous, id };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(projectsKeys.detail(context.id), context.previous);
      }
      toastApiError(error);
    },
    onSuccess: (project) => {
      queryClient.setQueryData(projectsKeys.detail(project.id), project);
      replaceInJournal(queryClient, project.id, project);
      toast.success(ui.projects.unarchivedDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.all });
    },
  });
}
