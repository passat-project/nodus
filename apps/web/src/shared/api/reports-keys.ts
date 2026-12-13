import type { ReportSection } from '@nodus/contracts';

/**
 * Ключи кэша TanStack Query раздела «Отчёты» — CANONICAL в `shared/api` (#1466).
 * Вынесены сюда, чтобы socket-инвалидация и вкладки проектов могли обращаться без
 * нарушения I6 (запрет кросс-импортов между `features/*`).
 */
export const reportKeys = {
  all: ['reports'] as const,
  trees: () => [...reportKeys.all, 'tree'] as const,
  tree: (section: ReportSection) => [...reportKeys.trees(), section] as const,
  lists: () => [...reportKeys.all, 'list'] as const,
  list: (params: { section?: string; scopeKind?: string; projectId?: string }) =>
    [...reportKeys.lists(), params] as const,
  details: () => [...reportKeys.all, 'detail'] as const,
  detail: (id: string) => [...reportKeys.details(), id] as const,
  shares: (id: string) => [...reportKeys.all, 'shares', id] as const,
  usage: (id: string) => [...reportKeys.all, 'usage', id] as const,
  builderSchema: () => [...reportKeys.all, 'builder-schema'] as const,
};
