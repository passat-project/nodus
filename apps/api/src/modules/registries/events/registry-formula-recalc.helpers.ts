import {
  CALENDAR_EVENTS,
  CORRESPONDENCE_EVENTS,
  CUSTOM_FIELD_EVENTS,
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type CustomFieldValue,
} from '@nodus/contracts';
import type { Prisma } from '../../../generated/prisma/client.js';

import { withSavepoint } from '../../../core/database/savepoint.js';
import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { RegistryRowsRepository } from '../registry-rows.repository.js';

/** События, на которые подписан фоновый пересчёт формул и инвалидация кэша видимости реестров. */
export const REGISTRY_FORMULA_RECALC_EVENTS = [
  CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
  REGISTRY_EVENTS.UPDATED,
  REGISTRY_EVENTS.ARCHIVED,
  REGISTRY_EVENTS.ROW_CREATED,
  REGISTRY_EVENTS.ROW_UPDATED,
  REGISTRY_EVENTS.ROW_DELETED,
  PROJECT_EVENTS.UPDATED,
  PROJECT_EVENTS.PARTICIPANTS_CHANGED,
  PROJECT_EVENTS.ROSTER_SYNCED,
  PROJECT_EVENTS.NODE_UPDATED,
  PROJECT_EVENTS.NODE_MOVED,
  PROJECT_EVENTS.NODE_DELETED,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.DELETED,
  TASK_EVENTS.TYPE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  WORKFLOW_EVENTS.TYPE_UPDATED,
  DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  DIRECTORY_EVENTS.USER_UPDATED,
  DIRECTORY_EVENTS.DEPARTMENT_DELETED,
] as const;

/**
 * Вычисляет и материализует формулы привязки (`field_bindings.default_formula`)
 * одной строки реестра в `registry_rows.custom_fields` внутри SAVEPOINT (BIZ-08).
 * Возвращает обновлённый объект `customFields` и список изменённых `fieldId`.
 */
export async function materializeRegistryRowBindings(
  tx: TransactionClient,
  rows: RegistryRowsRepository,
  formulaCells: FormulaCells | undefined,
  registryId: string,
  rowId: string,
  currentFields: Record<string, CustomFieldValue>,
  opts?: { skipSavepoint?: boolean },
): Promise<{ customFields: Record<string, CustomFieldValue>; changedFields: string[] }> {
  if (!formulaCells?.computeBindingValues) {
    return { customFields: currentFields, changedFields: [] };
  }
  const computed = await formulaCells.computeBindingValues(tx, 'registry_row', rowId, {
    placeId: registryId,
  });
  if (computed.changedFields.length === 0) {
    return { customFields: currentFields, changedFields: [] };
  }
  const nextFields: Record<string, CustomFieldValue> = { ...currentFields };
  for (const fieldId of computed.changedFields) {
    const val = computed.values[fieldId];
    if (val !== null && val !== undefined) nextFields[fieldId] = val;
    else delete nextFields[fieldId];
  }
  const write = () => rows.updateCustomFields(rowId, nextFields as Prisma.InputJsonValue, tx);
  if (opts?.skipSavepoint) {
    await write();
  } else {
    await withSavepoint(tx, `rf_${rowId.slice(0, 8)}`, write);
  }
  return { customFields: nextFields, changedFields: computed.changedFields };
}

/** Определяет, затронуло ли `workflow.type_updated` видимость задач типа (`restricted`). */
export function isTaskVisibilityChanged(fields: readonly unknown[]): boolean {
  return fields.some(
    (field) =>
      field === 'config.taskVisibility' || field === 'config.access' || field === 'taskVisibility',
  );
}

/** Определяет вид источника, SQL-рамку и `refId` строк реестра по событию контекста. */
export function contextScopeOf(
  eventType: string,
  payload: Record<string, unknown>,
): {
  sourceKind: 'project' | 'folder' | 'parent' | 'ref';
  filter: { projectId?: string; nodeId?: string; taskId?: string; letterId?: string };
  refId?: string;
} | null {
  if (eventType === PROJECT_EVENTS.UPDATED && typeof payload.projectId === 'string') {
    return {
      sourceKind: 'project',
      filter: { projectId: payload.projectId },
      refId: payload.projectId,
    };
  }
  if (eventType === PROJECT_EVENTS.NODE_UPDATED && typeof payload.nodeId === 'string') {
    return { sourceKind: 'folder', filter: { nodeId: payload.nodeId }, refId: payload.nodeId };
  }
  if (
    (eventType === TASK_EVENTS.UPDATED ||
      eventType === TASK_EVENTS.STAGE_CHANGED ||
      eventType === TASK_EVENTS.TYPE_CHANGED) &&
    typeof payload.taskId === 'string'
  ) {
    return { sourceKind: 'parent', filter: { taskId: payload.taskId }, refId: payload.taskId };
  }
  if (eventType === CORRESPONDENCE_EVENTS.LETTER_UPDATED && typeof payload.letterId === 'string') {
    return { sourceKind: 'ref', filter: { letterId: payload.letterId }, refId: payload.letterId };
  }
  return null;
}

/** Синхронизирует `project_id`/`node_id` строк реестра при переносе задачи или письма (BIZ-09). */
export async function syncMovedRegistryContexts(
  txRunner: TransactionRunner,
  rows: RegistryRowsRepository,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (typeof rows.syncContextByHost !== 'function') return;
  if (eventType === TASK_EVENTS.UPDATED && typeof payload.taskId === 'string') {
    const projectMoved =
      'projectId' in payload &&
      'previousProjectId' in payload &&
      payload.projectId !== payload.previousProjectId;
    const nodeMoved =
      'nodeId' in payload &&
      'previousNodeId' in payload &&
      payload.nodeId !== payload.previousNodeId;
    if (!projectMoved && !nodeMoved) return;
    const patch: { projectId?: string | null; nodeId?: string | null } = {};
    if (projectMoved)
      patch.projectId = typeof payload.projectId === 'string' ? payload.projectId : null;
    if (nodeMoved) patch.nodeId = typeof payload.nodeId === 'string' ? payload.nodeId : null;
    await txRunner.run((tx) =>
      rows.syncContextByHost({ taskId: payload.taskId as string }, patch, tx),
    );
    return;
  }
  if (
    eventType === CORRESPONDENCE_EVENTS.LETTER_REGISTERED &&
    typeof payload.letterId === 'string' &&
    typeof payload.projectId === 'string'
  ) {
    await txRunner.run((tx) =>
      rows.syncContextByHost(
        { letterId: payload.letterId as string },
        { projectId: payload.projectId as string, nodeId: null },
        tx,
      ),
    );
    return;
  }
  if (eventType === CORRESPONDENCE_EVENTS.LETTER_UPDATED && typeof payload.letterId === 'string') {
    const changes = Array.isArray(payload.changes)
      ? (payload.changes as { field?: unknown; to?: unknown }[])
      : [];
    const projectChange = changes.find((c) => c.field === 'projectId');
    if (!projectChange) return;
    const nextProjectId = typeof projectChange.to === 'string' ? projectChange.to : null;
    await txRunner.run((tx) =>
      rows.syncContextByHost(
        { letterId: payload.letterId as string },
        { projectId: nextProjectId, nodeId: null },
        tx,
      ),
    );
    return;
  }
  if (eventType === PROJECT_EVENTS.NODE_DELETED && typeof payload.nodeId === 'string') {
    await txRunner.run((tx) =>
      rows.syncContextByHost({ nodeId: payload.nodeId as string }, { nodeId: null }, tx),
    );
  }
}
