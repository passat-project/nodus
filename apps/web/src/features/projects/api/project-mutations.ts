import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  CounterpartyRef,
  CreateProjectBody,
  ProjectDetail,
  ProjectGroup,
  ProjectListItem,
  UpdateProjectBody,
  UserRef,
} from '@nodus/contracts';
import { SYSTEM_FIELD_IDS, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { withEmptyNumberConfirm } from '../../../shared/custom-fields/number-confirm.js';
import { matchesProjectFilters, type ProjectJournalFilters } from '../lib/project-journal.js';
import {
  JOURNAL_PREFIX,
  cachedUsers,
  replaceInJournal,
  userRefOf,
  type JournalPages,
} from './project-mutation-helpers.js';

/** Шифр из значений атрибутов (системное поле «Шифр», #631): строка или
 *  `null` — витринные поля строки журнала остаются производными. */
function codeOf(
  customFields: CreateProjectBody['customFields'] | UpdateProjectBody['customFields'],
): string | null {
  const value = customFields?.[SYSTEM_FIELD_IDS.projectCode];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Значения после патча (`null` удаляет ключ) — оптимистичный кэш карточки. */
function valuesPatched(
  current: ProjectDetail['customFields'],
  patch: NonNullable<UpdateProjectBody['customFields']>,
): ProjectDetail['customFields'] {
  const next = { ...current };
  for (const [fieldId, value] of Object.entries(patch)) {
    if (value === null) delete next[fieldId];
    else next[fieldId] = value;
  }
  return next;
}

/**
 * Создание проекта (пессимистичное, как `useCreateTask`):
 * в журнал вставляется только реально созданный сервером проект, чтобы при ошибке
 * валидации на заднем фоне не моргала и не пропадала временная строка;
 * текст ошибки отображается внутри самого окна создания без дублирующего тоста.
 */
export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    // Номер «при создании» с пустым полем (#630) — окно и повтор.
    mutationFn: (vars: { body: CreateProjectBody; client?: CounterpartyRef | null }) =>
      withEmptyNumberConfirm((confirmed) =>
        api<ProjectDetail>('/projects', {
          method: 'POST',
          body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
        }),
      ),
    onSuccess: (project) => {
      const item: ProjectListItem = project;
      const snapshot = queryClient.getQueriesData<JournalPages>({ queryKey: JOURNAL_PREFIX });
      for (const [key, data] of snapshot) {
        const filters = key[2] as ProjectJournalFilters;
        if (!data || !matchesProjectFilters(item, filters)) continue;
        queryClient.setQueryData<JournalPages>(key, {
          ...data,
          pages: data.pages.map((page, index) => {
            if (index !== 0) return page;
            const withoutDup = page.items.filter((row) => row.id !== item.id);
            const firstUnpinned = withoutDup.findIndex((row) => !row.isPinned);
            if (firstUnpinned === 0) {
              return { ...page, items: [item, ...withoutDup] };
            }
            if (firstUnpinned === -1) {
              return { ...page, items: [...withoutDup, item] };
            }
            return {
              ...page,
              items: [
                ...withoutDup.slice(0, firstUnpinned),
                item,
                ...withoutDup.slice(firstUnpinned),
              ],
            };
          }),
        });
      }
      queryClient.setQueryData(projectsKeys.detail(project.id), project);
      toast.success(ui.projects.createdDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.all });
    },
  });
}

/** Правка полей: оптимистичный патч карточки и строк журнала (I4). Шифр и
 *  заказчик — атрибуты: их значения едут в `customFields` (ключи системных
 *  полей), `client` — витринная ссылка для строки журнала (в тело не идёт). */
export function useUpdateProject(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { body: UpdateProjectBody; client?: CounterpartyRef | null }) =>
      api<ProjectDetail>(`/projects/${id}`, { method: 'PATCH', body: vars.body }),
    onMutate: async ({ body, client }) => {
      await queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) });
      const previous = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      const users = cachedUsers(queryClient);
      const groups = queryClient.getQueryData<ProjectGroup[]>(projectsKeys.groups()) ?? [];
      const portfolio = groups.find((entry) => entry.id === body.portfolioId);
      const patch: Partial<ProjectListItem> = {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.customFields && SYSTEM_FIELD_IDS.projectCode in body.customFields
          ? { code: codeOf(body.customFields) }
          : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
        ...(body.endDate !== undefined ? { endDate: body.endDate ?? null } : {}),
        ...(body.assistantIds !== undefined
          ? { assistants: [...new Set(body.assistantIds)].map((uid) => userRefOf(uid, users)) }
          : {}),
        ...(body.portfolioId !== undefined
          ? { portfolio: portfolio ? { id: portfolio.id, name: portfolio.name } : null }
          : {}),
        ...(client !== undefined ? { client } : {}),
      };
      replaceInJournal(queryClient, id, patch);
      if (previous) {
        queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), {
          ...previous,
          ...patch,
          ...(body.description !== undefined ? { description: body.description ?? '' } : {}),
          ...(body.startDate !== undefined ? { startDate: body.startDate ?? null } : {}),
          ...(body.customFields
            ? { customFields: valuesPatched(previous.customFields, body.customFields) }
            : {}),
        });
      }
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(projectsKeys.detail(id), context.previous);
      }
      toastApiError(error);
    },
    onSuccess: (project) => {
      queryClient.setQueryData(projectsKeys.detail(id), project);
      replaceInJournal(queryClient, id, project);
      toast.success(ui.projects.updatedDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.all });
    },
  });
}

export { useArchiveProject, useUnarchiveProject } from './project-archive-mutations.js';

/** Передача руководства (только действующий руководитель, Т5). */
export function useTransferProject(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { managerId: string; manager: UserRef }) =>
      api<ProjectDetail>(`/projects/${id}/transfer`, {
        method: 'POST',
        body: { managerId: vars.managerId },
      }),
    onMutate: async ({ managerId, manager }) => {
      const previous = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      replaceInJournal(queryClient, id, {
        manager,
        assistants: previous?.assistants.filter((a) => a.id !== managerId) ?? [],
      });
      return { previous };
    },
    onError: (error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(projectsKeys.detail(id), context.previous);
      toastApiError(error);
    },
    onSuccess: (project) => {
      queryClient.setQueryData(projectsKeys.detail(id), project);
      replaceInJournal(queryClient, id, project);
      toast.success(ui.projects.transferDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.all });
      void queryClient.invalidateQueries({ queryKey: ['chat'] });
    },
  });
}
