import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WorkflowRuleRun, WorkflowRuleState } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';

/** Журнал и состояние правил процесса (#448). */
export const ruleKeys = {
  all: ['workflow-rules'] as const,
  states: (workflowId: string) => [...ruleKeys.all, 'states', workflowId] as const,
  runs: (workflowId: string, ruleId: string) =>
    [...ruleKeys.all, 'runs', workflowId, ruleId] as const,
};

/** Состояния правил маршрута (`enabled=false` отключает фоновый запрос для пользователей без прав, I8). */
export function useRuleStates(workflowId: string, enabled = true) {
  return useQuery({
    queryKey: ruleKeys.states(workflowId),
    queryFn: () => api<WorkflowRuleState[]>(`/workflows/${workflowId}/rules/states`),
    enabled: enabled && Boolean(workflowId),
    staleTime: 15_000,
  });
}

export function useRuleRuns(workflowId: string, ruleId: string, enabled: boolean) {
  return useQuery({
    queryKey: ruleKeys.runs(workflowId, ruleId),
    queryFn: () => api<WorkflowRuleRun[]>(`/workflows/${workflowId}/rules/${ruleId}/runs?limit=50`),
    enabled,
    staleTime: 10_000,
  });
}

/** «Включить снова» после автоотключения: сброс счётчика сбоев. */
export function useEnableRule(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: string) =>
      api<WorkflowRuleState>(`/workflows/${workflowId}/rules/${ruleId}/enable`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ruleKeys.all }),
    onError: () => toast.error(ui.common.saveError),
  });
}
