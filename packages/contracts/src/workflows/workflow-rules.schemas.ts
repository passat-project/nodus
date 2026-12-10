import { z } from 'zod';

import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { STEP_LIMITS, stepConditionSchema, workflowStepSchema } from './workflow-steps.schemas.js';

/**
 * Правила процесса (#448, ADR-0037 п.7): «событие → условия → шаги» без
 * нажатия. Живут в документе маршрута типа (`WorkflowDraftDocument.rules`),
 * публикуются вместе с ним. Условия — общая выборка #635 и формулы, шаги —
 * каталог #634 и #436: второго механизма нет. Исполняются после события,
 * отдельно от действия человека, от имени системы; история записи —
 * «сделано правилом «…»» (`payload.via.kind === 'rule'`).
 */
export const RULE_LIMITS = {
  /** Правил в маршруте типа. */
  rules: 30,
  conditions: 10,
  /** Сбоев подряд до автоотключения. */
  failuresToDisable: 5,
  /** Порция массового события. */
  batch: 100,
  /** Глубина цепочки правил: сколько правил подряд может привести к
   *  изменению, прежде чем цепочка остановится (журнал — `chain`). Своё
   *  сделанное правило не запускает — это `onAutomation`, а `chain` держит
   *  цепочку разных правил на одном событии. */
  chain: 3,
} as const;

/** Событие правила. Проектные события (#38/#856) — в контракте сразу,
 *  источники подключают их задачи. docId: статус может быть новым `new:*`. */
export const workflowRuleEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('record_created') }),
  z.object({ kind: z.literal('stage_reached'), stageId: z.string().min(1) }),
  /** Достигнут статус с отметкой «результат выдан» (любой). */
  z.object({ kind: z.literal('result_issued') }),
  z.object({ kind: z.literal('field_changed'), field: customFieldKeySchema }),
  /** Задача, созданная из этой записи шагом «Создать задачи по шаблону»
   *  (#463), получила итог — вошла в итоговый статус с любым исходом. Запись
   *  события («эта запись» шагов) — по-прежнему хозяин правила; созданная
   *  задача доступна шагам как «запись события» (итог в чат). */
  z.object({ kind: z.literal('created_closed') }),
  /** Задача, созданная из этой записи, вернулась из итога в работу (#463). */
  z.object({ kind: z.literal('created_reopened') }),
  z.object({ kind: z.literal('node_created'), kindId: z.uuid() }),
  z.object({
    kind: z.literal('node_field_changed'),
    kindId: z.uuid(),
    field: customFieldKeySchema,
  }),
  z.object({ kind: z.literal('project_status_changed'), statusId: z.uuid() }),
  /** Строка добавлена, изменена или удалена в указанном реестре (#636): триггеры правил.
   *  Пустая строка допустима в черновике редактора; публикация требует UUID (`rule_registry_missing`). */
  z.object({
    kind: z.literal('registry_row_created'),
    registryId: z.union([z.uuid(), z.literal('')]),
  }),
  z.object({
    kind: z.literal('registry_row_updated'),
    registryId: z.union([z.uuid(), z.literal('')]),
  }),
  z.object({
    kind: z.literal('registry_row_deleted'),
    registryId: z.union([z.uuid(), z.literal('')]),
  }),
]);
export type WorkflowRuleEvent = z.infer<typeof workflowRuleEventSchema>;
export type WorkflowRuleEventKind = WorkflowRuleEvent['kind'];

/** События, которые есть у маршрута задачи/письма в этой версии. */
export const RECORD_RULE_EVENTS = [
  'record_created',
  'stage_reached',
  'result_issued',
  'field_changed',
  'created_closed',
  'created_reopened',
  'registry_row_created',
  'registry_row_updated',
  'registry_row_deleted',
] as const satisfies readonly WorkflowRuleEventKind[];

/** События правил по категории процесса (#448, #856): у проекта нет
 *  отметки «результат выдан», но доступны события папок и проекта. */
export const WORKFLOW_RULE_EVENTS_BY_CATEGORY = {
  task: RECORD_RULE_EVENTS,
  letter: RECORD_RULE_EVENTS,
  project: [
    'record_created',
    'stage_reached',
    'field_changed',
    'created_closed',
    'created_reopened',
    'node_created',
    'node_field_changed',
    'registry_row_created',
    'registry_row_updated',
    'registry_row_deleted',
  ],
} as const satisfies Record<ProcessCategory, readonly WorkflowRuleEventKind[]>;

/** События правил, у которых есть «запись события» — созданная задача (#463). */
export const CREATED_RECORD_RULE_EVENTS = [
  'created_closed',
  'created_reopened',
] as const satisfies readonly WorkflowRuleEventKind[];

export const workflowRuleSchema = z.object({
  /** uuid: попадает в `payload.via.ruleId` событий, сделанных правилом. */
  id: z.uuid(),
  name: z.string().trim().max(80),
  enabled: z.boolean().default(true),
  /** Владелец: отвечает за правило, получает уведомление об автоотключении;
   *  постановщик задач, созданных правилом, — по правилам шага #436. */
  ownerId: z.uuid().nullable(),
  event: workflowRuleEventSchema,
  conditions: z.array(stepConditionSchema).max(RULE_LIMITS.conditions).default([]),
  steps: z.array(workflowStepSchema).max(STEP_LIMITS.steps).default([]),
  /** Срабатывать и на изменения, сделанные кнопками и правилами. */
  onAutomation: z.boolean().default(false),
});
export type WorkflowRule = z.infer<typeof workflowRuleSchema>;

/** Итог запуска правила — журнал (#448). */
export const workflowRuleRunStatusSchema = z.enum(['done', 'skipped', 'failed']);
export type WorkflowRuleRunStatus = z.infer<typeof workflowRuleRunStatusSchema>;

/** Почему правило не сработало или упало. */
export const workflowRuleRunReasonSchema = z.discriminatedUnion('kind', [
  /** Условие №index не выполнено. */
  z.object({ kind: z.literal('condition'), index: z.number().int().min(0) }),
  /** Изменение сделано кнопкой или правилом, а «срабатывать на них» выключено. */
  z.object({ kind: z.literal('automation') }),
  /** Цепочка правил длиннее `RULE_LIMITS.chain`: дальше правило не идёт. */
  z.object({ kind: z.literal('chain') }),
  z.object({ kind: z.literal('disabled') }),
  /** Шаг упал — те же детали, что у отказа шага кнопки. */
  z.object({ kind: z.literal('step'), details: z.record(z.string(), z.unknown()) }),
  /** Пояснение движка схемы проекта (ошибка или причина пропуска). */
  z.object({ kind: z.literal('scheme'), detail: z.string().max(500) }),
  z.object({ kind: z.literal('error'), message: z.string().max(500) }),
]);
export type WorkflowRuleRunReason = z.infer<typeof workflowRuleRunReasonSchema>;

export const workflowRuleRunSchema = z.object({
  id: z.uuid(),
  ruleId: z.string(),
  recordKind: z.enum(['task', 'letter', 'project', 'node', 'registry_row']),
  recordId: z.uuid(),
  /** Имя записи — только если она видна смотрящему журнал. */
  recordName: z.string().nullable(),
  eventId: z.uuid(),
  status: workflowRuleRunStatusSchema,
  reason: workflowRuleRunReasonSchema.nullable(),
  /** Что сделали шаги: номер шага и затронутые записи (видимые). */
  report: z.array(
    z.object({
      step: z.string(),
      kind: z.string(),
      skipped: z.boolean(),
      records: z.array(z.object({ kind: z.string(), id: z.uuid(), name: z.string().nullable() })),
    }),
  ),
  createdAt: z.iso.datetime(),
});
export type WorkflowRuleRun = z.infer<typeof workflowRuleRunSchema>;

/** Состояние правила вне документа: сбои подряд и автоотключение. */
export const workflowRuleStateSchema = z.object({
  ruleId: z.string(),
  failures: z.number().int().min(0),
  disabledAt: z.iso.datetime().nullable(),
});
export type WorkflowRuleState = z.infer<typeof workflowRuleStateSchema>;

/** `GET /workflows/:id/rules/:ruleId/runs?limit=50` — последние запуски. */
export const workflowRuleRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type WorkflowRuleRunsQuery = z.infer<typeof workflowRuleRunsQuerySchema>;

/** Ответы журнала и состояний правил (#448). */
export const workflowRuleRunsSchema = z.array(workflowRuleRunSchema);
export type WorkflowRuleRuns = z.infer<typeof workflowRuleRunsSchema>;
export const workflowRuleStatesSchema = z.array(workflowRuleStateSchema);
export type WorkflowRuleStates = z.infer<typeof workflowRuleStatesSchema>;
