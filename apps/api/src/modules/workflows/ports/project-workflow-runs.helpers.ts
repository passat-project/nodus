import { createHash } from 'node:crypto';
import type { ProjectStage, StageColor, StageOutcome, TaskSystemState } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectTypeWorkflowRef, SchemeRuleRunWrite } from './project-workflow-bridge.port.js';

/**
 * Хелперы каталога стадий, расширения по `sourceStageId` и журнала запусков схемы
 * в `workflow_rule_runs` (#38, #856): вынесены из `project-workflow-bridge.provider.ts`
 * и `project-workflow-instance.helpers.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Собирает отсортированный каталог стадий переданных типов проектов. */
export function buildProjectStagesCatalog(
  projectTypes: readonly ProjectTypeWorkflowRef[],
  stageRows: readonly {
    id: string;
    workflowId: string;
    name: string;
    color: string;
    sortOrder: number;
    systemState: string;
    outcome: string | null;
  }[],
): ProjectStage[] {
  const byWorkflow = new Map<string, ProjectTypeWorkflowRef[]>();
  for (const type of projectTypes) {
    const list = byWorkflow.get(type.workflowId) ?? [];
    list.push(type);
    byWorkflow.set(type.workflowId, list);
  }
  const result: ProjectStage[] = [];
  for (const row of stageRows) {
    const owners = byWorkflow.get(row.workflowId) ?? [];
    for (const owner of owners) {
      result.push({
        id: row.id,
        name: row.name,
        order: row.sortOrder,
        systemState: row.systemState as TaskSystemState,
        color: row.color as StageColor,
        ...(row.outcome ? { outcome: row.outcome as StageOutcome } : {}),
        typeId: owner.id,
        typeName: owner.name,
      });
    }
  }
  return result.sort(
    (a, b) =>
      a.order - b.order ||
      a.name.localeCompare(b.name, 'ru') ||
      (a.typeName ?? '').localeCompare(b.typeName ?? '', 'ru'),
  );
}

/** Расширяет список id стадий типов проектов id всех экземплярных стадий с таким `sourceStageId` (#38). */
export async function expandStageIdsBySourceInDb(
  db: Prisma.TransactionClient | { workflowStage: TransactionClient['workflowStage'] },
  stageIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(stageIds)];
  if (unique.length === 0) return [];
  const copies = await db.workflowStage.findMany({
    where: { sourceStageId: { in: unique } },
    select: { id: true },
  });
  return [...new Set([...unique, ...copies.map((c) => c.id)])];
}

/** Возвращает упорядоченный список id стадий типов + их экземплярных копий для `sortBy=stage` (#38). */
export async function orderStageIdsWithCopiesInDb(
  db: { workflowStage: TransactionClient['workflowStage'] },
  baseIds: readonly string[],
): Promise<string[]> {
  if (baseIds.length === 0) return [];
  const copies = await db.workflowStage.findMany({
    where: { sourceStageId: { in: [...baseIds] } },
    select: { id: true, sourceStageId: true },
  });
  const bySource = new Map<string, string[]>();
  for (const copy of copies) {
    if (!copy.sourceStageId) continue;
    const list = bySource.get(copy.sourceStageId) ?? [];
    list.push(copy.id);
    bySource.set(copy.sourceStageId, list);
  }
  const ordered: string[] = [];
  for (const id of baseIds) ordered.push(id, ...(bySource.get(id) ?? []));
  return ordered;
}

/** Детерминированно преобразует строковый ключ события схемы в UUID для `workflow_rule_runs.event_id`. */
export function schemeEventKeyToUuid(eventKey: string): string {
  const bytes = createHash('sha256').update(eventKey).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Сработавшие `edgeId` (`ruleId` с префиксом `scheme:` или `scheme:hit:`) из `workflow_rule_runs`. */
export async function firedSchemeEdgeIdsInDb(
  db: { workflowRuleRun: TransactionClient['workflowRuleRun'] },
  workflowId: string,
): Promise<string[]> {
  const rows = await db.workflowRuleRun.findMany({
    where: { workflowId, status: 'done', ruleId: { startsWith: 'scheme:' } },
    select: { ruleId: true },
    distinct: ['ruleId'],
  });
  return [
    ...new Set(
      rows.map((r) =>
        r.ruleId.startsWith('scheme:hit:')
          ? r.ruleId.slice('scheme:hit:'.length)
          : r.ruleId.slice('scheme:'.length),
      ),
    ),
  ];
}

/** Сработавшие пары `${edgeId}:${recordId}` (`ruleId` с префиксом `scheme:hit:`) из `workflow_rule_runs`. */
export async function firedSchemeEdgeRecordKeysInDb(
  db: { workflowRuleRun: TransactionClient['workflowRuleRun'] },
  workflowId: string,
): Promise<string[]> {
  const rows = await db.workflowRuleRun.findMany({
    where: { workflowId, status: 'done', ruleId: { startsWith: 'scheme:hit:' } },
    select: { ruleId: true, recordId: true },
  });
  return [...new Set(rows.map((r) => `${r.ruleId.slice('scheme:hit:'.length)}:${r.recordId}`))];
}

/** Проверяет наличие записи запуска связи схемы в `workflow_rule_runs` (дедуп). */
export async function hasSchemeRuleRunInDb(
  db: { workflowRuleRun: TransactionClient['workflowRuleRun'] },
  workflowId: string,
  ruleId: string,
  eventKey: string,
): Promise<boolean> {
  const row = await db.workflowRuleRun.findFirst({
    where: { workflowId, ruleId, eventId: schemeEventKeyToUuid(eventKey) },
    select: { id: true },
  });
  return row !== null;
}

/** Идемпотентная запись запуска связи схемы в `workflow_rule_runs` (#38 п.19). */
export async function recordSchemeRuleRunInDb(
  tx: TransactionClient,
  run: SchemeRuleRunWrite,
): Promise<boolean> {
  const detail = run.error ?? run.reason ?? null;
  const reasonObj = detail ? { kind: 'scheme' as const, detail: detail.slice(0, 500) } : null;
  const res = await tx.workflowRuleRun.createMany({
    data: [
      {
        workflowId: run.workflowId,
        ruleId: run.ruleId,
        recordKind: run.recordKind,
        recordId: run.recordId,
        eventId: schemeEventKeyToUuid(run.eventId),
        status: run.status === 'succeeded' ? 'done' : run.status,
        reason: reasonObj ? (reasonObj as Prisma.InputJsonValue) : Prisma.JsonNull,
        report: [
          {
            step: '1',
            kind: 'scheme',
            skipped: run.status === 'skipped',
            records: [{ kind: run.recordKind, id: run.recordId }],
            label: run.ruleName.slice(0, 120),
          },
        ] as Prisma.InputJsonValue,
      },
    ],
    skipDuplicates: true,
  });
  return res.count > 0;
}
