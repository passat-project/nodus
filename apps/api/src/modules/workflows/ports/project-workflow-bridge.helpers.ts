import { randomUUID } from 'node:crypto';
import type { StageColor, StageOutcome, TaskSystemState } from '@nodus/contracts';

import type { ProjectWorkflowStage } from './project-workflow-bridge.port.js';

/** Минимальная строка таблицы `workflow_stages` для маппинга в DTO моста проектов. */
export interface BridgeStageRow {
  id: string;
  workflowId: string;
  name: string;
  color: string;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  isInitial: boolean;
}

/** Приводит строку `workflow_stages` к структуре `ProjectWorkflowStage`. */
export function toBridgeStageDto(row: BridgeStageRow): ProjectWorkflowStage {
  return {
    id: row.id,
    workflowId: row.workflowId,
    name: row.name,
    color: row.color as StageColor,
    sortOrder: row.sortOrder,
    systemState: row.systemState as TaskSystemState,
    outcome: (row.outcome as StageOutcome | null) ?? null,
    isInitial: row.isInitial,
  };
}

/** Перемаппинг координат холста при копировании маршрута проекта (#856). */
export function remapBridgeLayout(
  raw: unknown,
  stageIdMap: ReadonlyMap<string, string>,
  transitionIdMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const layout = raw as { stages?: Record<string, unknown>; transitions?: Record<string, unknown> };
  const stages: Record<string, unknown> = {};
  for (const [oldId, point] of Object.entries(layout.stages ?? {})) {
    const nextId = stageIdMap.get(oldId);
    if (nextId) stages[nextId] = point;
  }
  const transitions: Record<string, unknown> = {};
  for (const [oldId, edge] of Object.entries(layout.transitions ?? {})) {
    const nextId = transitionIdMap.get(oldId);
    if (nextId) transitions[nextId] = edge;
  }
  return { stages, transitions };
}

/** Перемаппинг ссылок правил `stage_reached` при копировании маршрута проекта (#856). */
export function remapBridgeRules(raw: unknown, stageIdMap: ReadonlyMap<string, string>): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const rule = item as { id?: string; event?: { kind?: string; stageId?: string } };
    const nextEvent =
      rule.event?.kind === 'stage_reached' && rule.event.stageId
        ? { ...rule.event, stageId: stageIdMap.get(rule.event.stageId) ?? rule.event.stageId }
        : rule.event;
    return { ...rule, id: randomUUID(), ...(nextEvent ? { event: nextEvent } : {}) };
  });
}
