import type { WorkflowRuleState } from '@nodus/contracts';
import { z } from 'zod';

import type { RuleStateRow } from './workflow-rules.repository.js';

/** Что шаг записал в журнал: номер шага и затронутые записи (без имён). */
export const storedReportSchema = z.array(
  z.object({
    step: z.string(),
    kind: z.string(),
    skipped: z.boolean(),
    records: z.array(z.object({ kind: z.string(), id: z.uuid() })),
  }),
);

/** Имена записей журнала: «имя или null» — невидимое смотрящему не раскрывается. */
export interface RecordNames {
  task: Map<string, string>;
  letter: Map<string, string>;
  project: Map<string, string>;
  node: Map<string, string>;
  registryRow: Map<string, string>;
}

/** Запись в деталях отказа шага (`reason.details.record` журнала). */
export interface StepReasonRecord {
  id: string;
  entityKind: string;
  name: string;
}

/** Запись отказа шага из деталей причины: без неё причина — только текст. */
export function stepRecordOf(details: Record<string, unknown>): StepReasonRecord | null {
  const record = details['record'];
  if (typeof record !== 'object' || record === null) return null;
  const { id, entityKind, name } = record as Record<string, unknown>;
  if (typeof id !== 'string' || typeof entityKind !== 'string' || typeof name !== 'string') {
    return null;
  }
  return { id, entityKind, name };
}

/** Выбирает карту видимых имён для заданного вида записи журнала. */
export function namesOfKind(names: RecordNames, kind: string): Map<string, string> {
  if (kind === 'letter') return names.letter;
  if (kind === 'project') return names.project;
  if (kind === 'node') return names.node;
  if (kind === 'registry_row') return names.registryRow;
  return names.task;
}

/** Преобразует строку состояния правила из БД в DTO ответа API. */
export function stateOf(row: RuleStateRow): WorkflowRuleState {
  return {
    ruleId: row.ruleId,
    failures: row.failures,
    disabledAt: row.disabledAt?.toISOString() ?? null,
  };
}
