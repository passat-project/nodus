import { useQuery } from '@tanstack/react-query';
import type { ProcessType, ResolveCreationResponse } from '@nodus/contracts';

import { api } from '../api-client.js';
import { workflowKeys } from '../workflow/workflow-api.js';

/**
 * Пре-резолв формы создания задачи для типов с условными ветками старта (#1808 Р7/Р9):
 * вызывает `POST /workflows/types/:id/resolve-creation` только при наличии `startBranches`
 * на типе. При 0 веток запрос не выполняется вовсе (нулевая нагрузка на обычные типы).
 */
export function useResolvedCreation({
  enabled,
  type,
  projectId,
  nodeId,
  parentId,
}: {
  enabled: boolean;
  type: ProcessType | undefined;
  projectId?: string | null;
  nodeId?: string | null;
  parentId?: string | null;
}) {
  const hasBranches = Boolean(type && (type.startBranches?.length ?? 0) > 0);
  const active = enabled && hasBranches && type !== undefined;
  const ctx = {
    projectId: projectId ?? null,
    nodeId: nodeId ?? null,
    parentId: parentId ?? null,
  };

  const query = useQuery({
    queryKey: workflowKeys.resolveCreation(type?.id ?? 'none', ctx),
    queryFn: () =>
      api<ResolveCreationResponse>(`/workflows/types/${type!.id}/resolve-creation`, {
        method: 'POST',
        body: {
          ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
          ...(ctx.parentId ? { parentId: ctx.parentId } : {}),
        },
      }),
    enabled: active,
    staleTime: 30_000,
    retry: 1,
  });

  return {
    /** У типа есть ветки старта и форма приходит из `resolve-creation`. */
    active,
    /** Форма ещё грузится — показать скелетон и заблокировать «Создать». */
    isLoading: active && query.isPending,
    /** Не удалось подобрать форму — показать ошибку с кнопкой «Повторить». */
    isError: active && query.isError,
    data: active ? query.data : undefined,
    retry: () => {
      void query.refetch();
    },
  };
}
