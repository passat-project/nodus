import { useMemo } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  typeAllowedInProjectType,
  ui,
  type PreviewStartWorksBody,
  type PreviewStartWorksResponse,
  type ProcessType,
  type ProjectInstanceSchemeResponse,
  type ProjectSchemeDocument,
  type ProjectSchemeLayoutPatch,
  type ProjectSchemeUsageResponse,
  type SaveProjectSchemeLayoutResult,
  type SchemeTaskTypeFacts,
  type StageColor,
  type TaskSystemState,
  type UpdateProjectInstanceSchemeBody,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { workflowDetailOptions } from '../../../shared/workflow/workflow-api.js';

/** Ключи кэша TanStack Query для схемы идущего проекта и проверок использования (#38). */
export const projectSchemeKeys = {
  instance: (projectId: string) => [...projectsKeys.detail(projectId), 'scheme'] as const,
  nodeKindUsage: (kindId: string) => ['node-kinds', kindId, 'usage'] as const,
  processTypeUsage: (typeId: string) => ['process-types', typeId, 'usage'] as const,
};

/** Загрузка своей схемы идущего проекта (`GET /projects/:id/scheme`, #38 п.15). */
export function useProjectInstanceScheme(projectId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: projectSchemeKeys.instance(projectId ?? ''),
    queryFn: () =>
      api<ProjectInstanceSchemeResponse>(`/projects/${encodeURIComponent(projectId ?? '')}/scheme`),
    enabled: Boolean(projectId) && enabled,
    staleTime: 10_000,
  });
}

/** Сохранение визуальной раскладки схемы типа проекта без публикации (`PUT /projects/types/:id/scheme/layout`, #1376). */
export function saveProjectTypeSchemeLayout(
  typeId: string,
  patch: ProjectSchemeLayoutPatch,
  signal?: AbortSignal,
): Promise<SaveProjectSchemeLayoutResult> {
  return api<SaveProjectSchemeLayoutResult>(
    `/projects/types/${encodeURIComponent(typeId)}/scheme/layout`,
    { method: 'PUT', body: patch, signal },
  );
}

/** Сохранение визуальной раскладки схемы идущего проекта без причины (`PUT /projects/:id/scheme/layout`, #1376). */
export function saveProjectInstanceSchemeLayout(
  projectId: string,
  patch: ProjectSchemeLayoutPatch,
  signal?: AbortSignal,
): Promise<SaveProjectSchemeLayoutResult> {
  return api<SaveProjectSchemeLayoutResult>(
    `/projects/${encodeURIComponent(projectId)}/scheme/layout`,
    { method: 'PUT', body: patch, signal },
  );
}

/** Сохранение схемы идущего проекта с обязательной причиной (`PUT /projects/:id/scheme`). */
export function useUpdateProjectInstanceScheme(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateProjectInstanceSchemeBody) =>
      api<ProjectInstanceSchemeResponse>(`/projects/${encodeURIComponent(projectId)}/scheme`, {
        method: 'PUT',
        body,
      }),
    onSuccess: (updated) => {
      toast.success(ui.projects.savedDone);
      queryClient.setQueryData(projectSchemeKeys.instance(projectId), updated);
      void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.history(projectId) });
    },
    onError: (error) => toastApiError(error),
  });
}

/** Превью стартовых работ для страницы «Исполнители и сроки» (`POST /projects/scheme/preview-start`). */
export function usePreviewStartWorks() {
  return useMutation({
    mutationFn: (body: PreviewStartWorksBody) =>
      api<PreviewStartWorksResponse>('/projects/scheme/preview-start', {
        method: 'POST',
        body,
      }),
  });
}

/** Сводка ссылок схем на тип папки (`GET /projects/node-kinds/:id/usage`, #38 п.20). */
export function useNodeKindUsage(kindId: string | null | undefined, enabled = false) {
  return useQuery({
    queryKey: projectSchemeKeys.nodeKindUsage(kindId ?? ''),
    queryFn: () =>
      api<ProjectSchemeUsageResponse>(
        `/projects/node-kinds/${encodeURIComponent(kindId ?? '')}/usage`,
      ),
    enabled: Boolean(kindId) && enabled,
    staleTime: 0,
  });
}

/** Сводка ссылок схем на тип задачи (`GET /workflows/types/:id/usage`, #38 п.20). */
export function useProcessTypeUsage(typeId: string | null | undefined, enabled = false) {
  return useQuery({
    queryKey: projectSchemeKeys.processTypeUsage(typeId ?? ''),
    queryFn: () =>
      api<ProjectSchemeUsageResponse>(`/workflows/types/${encodeURIComponent(typeId ?? '')}/usage`),
    enabled: Boolean(typeId) && enabled,
    staleTime: 0,
  });
}

/** Краткое описание статуса маршрута типа задачи для раскрытия на карточке схемы. */
export interface SchemeTaskStageSummary {
  id: string;
  name: string;
  color: StageColor;
  systemState: TaskSystemState;
}

/**
 * Собирает карту фактов о типах задач (`SchemeTaskTypeFacts`) и карту статусов их маршрутов
 * (`stagesByTypeId`) для живой проверки и раскрытия статусов на карточках схемы (#38 п.18).
 */
export function useSchemeTaskTypeFacts(
  processTypes: readonly ProcessType[],
  scheme: ProjectSchemeDocument,
  projectTypeId?: string | null,
): {
  facts: Map<string, SchemeTaskTypeFacts>;
  stagesByTypeId: Map<string, readonly SchemeTaskStageSummary[]>;
  loading: boolean;
} {
  const activeTaskTypes = useMemo(
    () => processTypes.filter((t) => t.category === 'task' && t.archivedAt === null),
    [processTypes],
  );
  const usedWorkflowIds = useMemo(() => {
    const usedTypeIds = new Set(scheme.cards.map((c) => c.typeId));
    const ids = new Set<string>();
    for (const t of activeTaskTypes) {
      if (usedTypeIds.has(t.id) && t.workflowId) ids.add(t.workflowId);
    }
    return [...ids];
  }, [activeTaskTypes, scheme.cards]);

  const workflowQueries = useQueries({
    queries: usedWorkflowIds.map((wfId) => workflowDetailOptions(wfId)),
  });
  const loading = workflowQueries.some((q) => q.isPending);
  // Стабилизируем пересчёт по меткам обновления данных, а не по ссылке массива `useQueries`.
  const wfStamp = workflowQueries
    .map((q) => `${q.dataUpdatedAt}:${q.data?.version ?? 0}`)
    .join('|');

  const { facts, stagesByTypeId } = useMemo(() => {
    const wfById = new Map<string, (typeof workflowQueries)[number]['data']>();
    usedWorkflowIds.forEach((wfId, idx) => {
      wfById.set(wfId, workflowQueries[idx]?.data);
    });
    const nextFacts = new Map<string, SchemeTaskTypeFacts>();
    const nextStages = new Map<string, readonly SchemeTaskStageSummary[]>();
    for (const t of activeTaskTypes) {
      const doc = wfById.get(t.workflowId)?.document;
      const stages = doc?.stages ?? [];
      nextFacts.set(t.id, {
        id: t.id,
        allowedInProjectType: projectTypeId
          ? typeAllowedInProjectType(t.config.creation, projectTypeId)
          : true,
        folderKindId: t.config.creation.folderKindId,
        stageIds: new Set(stages.map((st) => st.id)),
        transitionIds: new Set((doc?.transitions ?? []).map((tr) => tr.id)),
        actionIds: new Set((doc?.actions ?? []).map((a) => a.id)),
      });
      nextStages.set(
        t.id,
        stages.map((st) => ({
          id: st.id,
          name: st.name,
          color: st.color,
          systemState: st.systemState,
        })),
      );
    }
    return { facts: nextFacts, stagesByTypeId: nextStages };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- пересчитываем только при реальной смене загруженных маршрутов
  }, [activeTaskTypes, projectTypeId, usedWorkflowIds, wfStamp]);

  return { facts, stagesByTypeId, loading };
}
