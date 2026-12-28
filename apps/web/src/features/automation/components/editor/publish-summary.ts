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

/** Сводка изменений по правилам автоматизации: добавлено, удалено, вкл/выкл, изменено или порядок (#1966). */
function ruleSummaryParts(baseline: WorkflowDraftDocument, next: WorkflowDraftDocument): string[] {
  const prevRules = baseline.rules ?? [];
  const nextRules = next.rules ?? [];
  const prevById = new Map(prevRules.map((rule) => [rule.id, rule]));
  const nextById = new Map(nextRules.map((rule) => [rule.id, rule]));

  const added = nextRules.filter((rule) => !prevById.has(rule.id)).length;
  const removed = prevRules.filter((rule) => !nextById.has(rule.id)).length;
  let enabled = 0;
  let disabled = 0;
  let changed = 0;

  for (const rule of nextRules) {
    const before = prevById.get(rule.id);
    if (!before || JSON.stringify(before) === JSON.stringify(rule)) continue;
    // Отличаем чистое переключение тумблера от редактирования содержимого правила.
    if (
      before.enabled !== rule.enabled &&
      JSON.stringify({ ...before, enabled: rule.enabled }) === JSON.stringify(rule)
    ) {
      if (rule.enabled) enabled += 1;
      else disabled += 1;
    } else {
      changed += 1;
    }
  }

  const parts: string[] = [];
  if (added) parts.push(`+${added} ${pluralRu(added, ui.automation.statRules)}`);
  if (removed) parts.push(`−${removed} ${pluralRu(removed, ui.automation.statRules)}`);
  if (changed) parts.push(`${changed} ${pluralRu(changed, ui.automation.rulesChangedForms)}`);
  if (enabled) parts.push(`${enabled} ${pluralRu(enabled, ui.automation.rulesEnabledForms)}`);
  if (disabled) parts.push(`${disabled} ${pluralRu(disabled, ui.automation.rulesDisabledForms)}`);
  if (
    parts.length === 0 &&
    prevRules.length === nextRules.length &&
    prevRules.some((rule, index) => nextRules[index]?.id !== rule.id)
  ) {
    parts.push(ui.automation.publishRulesOrderChanged);
  }
  return parts;
}

/** Сводка изменений по действиям без смены статуса (#1966). */
function actionSummaryParts(
  baseline: WorkflowDraftDocument,
  next: WorkflowDraftDocument,
): string[] {
  const prevActions = baseline.actions ?? [];
  const nextActions = next.actions ?? [];
  const prevById = new Map(prevActions.map((action) => [action.id, action]));
  const nextById = new Map(nextActions.map((action) => [action.id, action]));

  const added = nextActions.filter((action) => !prevById.has(action.id)).length;
  const removed = prevActions.filter((action) => !nextById.has(action.id)).length;
  const changed = nextActions.filter((action) => {
    const before = prevById.get(action.id);
    return before && JSON.stringify(before) !== JSON.stringify(action);
  }).length;

  const parts: string[] = [];
  if (added) parts.push(`+${added} ${pluralRu(added, ui.automation.statActions)}`);
  if (removed) parts.push(`−${removed} ${pluralRu(removed, ui.automation.statActions)}`);
  if (changed) parts.push(`${changed} ${pluralRu(changed, ui.automation.actionsChangedForms)}`);
  return parts;
}

/** Сводка публикации маршрута: «+2 статуса, −1 статус, 3 кнопки изменены, +1 правило». */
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
  parts.push(...actionSummaryParts(baseline, next));
  parts.push(...ruleSummaryParts(baseline, next));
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
