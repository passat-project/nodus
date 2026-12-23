import type { WorkflowDraftDocument } from '@nodus/contracts';
import { ErrorCode, ui } from '@nodus/contracts';

import { ApiError } from '../../../../shared/api-client.js';
import { pluralRu } from '../../lib/plural-ru.js';

/** Дефолт переноса удаляемой стадии: первый живой статус того же этапа, иначе начальный. */
export function defaultTargetOf(
  baseline: WorkflowDraftDocument,
  doc: WorkflowDraftDocument,
  removedStageId: string,
): string {
  const removedStage = baseline.stages.find((s) => s.id === removedStageId);
  if (!removedStage) return '';
  return (
    doc.stages.find((s) => s.systemState === removedStage.systemState)?.id ??
    doc.stages.find((s) => s.isInitial)?.id ??
    doc.stages[0]?.id ??
    ''
  );
}

/** Сводка публикации маршрута: «+2 статуса, −1 статус, 3 кнопки изменены». */
export function publishSummary(
  baseline: WorkflowDraftDocument,
  next: WorkflowDraftDocument,
): string {
  const addedStages = next.stages.filter((s) => !baseline.stages.some((b) => b.id === s.id)).length;
  const removedStages = baseline.stages.filter(
    (s) => !next.stages.some((n) => n.id === s.id),
  ).length;
  const addedTransitions = next.transitions.filter(
    (t) => !baseline.transitions.some((b) => b.id === t.id),
  ).length;
  const removedTransitions = baseline.transitions.filter(
    (t) => !next.transitions.some((n) => n.id === t.id),
  ).length;
  const changedStages = next.stages.filter((s) => {
    const before = baseline.stages.find((b) => b.id === s.id);
    return before && JSON.stringify(before) !== JSON.stringify(s);
  }).length;
  const changedTransitions = next.transitions.filter((t) => {
    const before = baseline.transitions.find((b) => b.id === t.id);
    return before && JSON.stringify(before) !== JSON.stringify(t);
  }).length;

  const parts: string[] = [];
  if (addedStages) parts.push(`+${addedStages} ${pluralRu(addedStages, ui.automation.statStages)}`);
  if (removedStages) {
    parts.push(`−${removedStages} ${pluralRu(removedStages, ui.automation.statStages)}`);
  }
  if (changedStages) {
    parts.push(`${changedStages} ${pluralRu(changedStages, ui.automation.stagesChangedForms)}`);
  }
  if (addedTransitions) {
    parts.push(`+${addedTransitions} ${pluralRu(addedTransitions, ui.automation.statButtons)}`);
  }
  if (removedTransitions) {
    parts.push(`−${removedTransitions} ${pluralRu(removedTransitions, ui.automation.statButtons)}`);
  }
  if (changedTransitions) {
    parts.push(
      `${changedTransitions} ${pluralRu(changedTransitions, ui.automation.buttonsChangedForms)}`,
    );
  }
  if (JSON.stringify(baseline.layout ?? null) !== JSON.stringify(next.layout ?? null)) {
    parts.push(ui.automation.publishLayoutChanged);
  }
  if (JSON.stringify(baseline.creation ?? null) !== JSON.stringify(next.creation ?? null)) {
    parts.push(ui.automation.publishCreationChanged);
  }
  if (JSON.stringify(baseline.startBranches ?? []) !== JSON.stringify(next.startBranches ?? [])) {
    parts.push(ui.automation.panel.startBranchesTitle.toLocaleLowerCase('ru'));
  }
  return parts.length > 0 ? parts.join(', ') : ui.automation.publishNothingChanged;
}

/** Счётчики сущностей в удаляемых статусах из отказа 422 `WORKFLOW_MIGRATION_REQUIRED`. */
export function migrationGaps(error: unknown): Record<string, number> {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.WORKFLOW_MIGRATION_REQUIRED) {
    return {};
  }
  const stages = (error.details?.stages ?? []) as { stageId: string; count?: number }[];
  return Object.fromEntries(stages.map((s) => [s.stageId, s.count ?? 0]));
}

/** Идентификаторы удаляемых стадий, для которых сервер обязательно требует перенос
 *  (даже если видимый счётчик равен 0). */
export function migrationRequiredIds(error: unknown): string[] {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.WORKFLOW_MIGRATION_REQUIRED) {
    return [];
  }
  const explicit = error.details?.requiredMigrationIds;
  if (Array.isArray(explicit)) {
    return explicit.filter((id): id is string => typeof id === 'string');
  }
  const stages = (error.details?.stages ?? []) as { stageId?: string }[];
  return stages.map((s) => s.stageId).filter((id): id is string => typeof id === 'string');
}
