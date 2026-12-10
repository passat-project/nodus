/* eslint-disable nodus-internal/max-lines-warn -- #463 расширил реестр одной ответственности; разрез — долг #785 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type WorkflowRuleEvent,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import {
  CONDITION_RECORDS_READER,
  type ConditionRecordsReader,
} from '../../custom-fields/ports/condition-records.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../projects/ports/field-binding-targets.port.js';
import { ProcessTypesRepository } from '../types/process-types.repository.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import { WorkflowRulesQueue, type RuleJobData } from './workflow-rules.queue.js';
import { WorkflowRulesRepository } from './workflow-rules.repository.js';

/** Что событие outbox говорит о записи-хозяине правила. */
interface RuleEventFacts {
  recordKind: 'task' | 'letter' | 'project';
  recordId: string;
  /** Создание записи (`record_created`). */
  created: boolean;
  /** Исходная стадия события смены стадии (чтобы `result_issued` стрелял только при входе). */
  fromStageId?: string | null;
  /** Целевая стадия события смены стадии (`stage_reached`, `result_issued`). */
  stageId: string | null;
  /** Изменённые ключи полей правки (`field_changed`): `cf.<id>`. */
  changedFields: ReadonlySet<string>;
  /** Задача, созданная из этой записи, получила итог / вернулась в работу
   *  (#463): хозяин правила — запись-источник, задача — «запись события». */
  createdEvent?: { kind: 'created_closed' | 'created_reopened'; taskId: string };
}

/** Что событие outbox говорит о папке-хозяине правила (#448/#38). */
interface NodeEventFacts {
  nodeId: string;
  /** Вид папки из события: у правки — только если вид сменился. */
  kindId: string | null;
  /** Появление папки (`node_created`). */
  created: boolean;
  /** Изменённые ключи правки папки (`node_field_changed`): `cf.<id>`. */
  changedFields: ReadonlySet<string>;
}

const EMPTY_FIELDS: ReadonlySet<string> = new Set();

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * Обработчики событий записей для правил процесса (#448): задача или письмо
 * создана / сменила стадию / изменена → опубликованные правила маршрута типа
 * с подходящим событием ставятся в очередь `workflow-rules` ОДНИМ заданием на
 * событие × запись, правила в данных — списком в порядке документа (ключ
 * `маршрут × запись × событие` — повтор события не даёт второго запуска).
 * Обработчик только ставит задание: условия, шаги, счётчики сбоев и журнал —
 * дело воркера (транзакция правила не трогает действие человека).
 *
 * События папки дерева проекта (`project.node_created`,
 * `project.node_updated`) — тот же путь с хостом-папкой: правила
 * `node_created`/`node_field_changed` живут в документах опубликованных
 * маршрутов; маршрут папки ищется через порт проектов (вид → тип проекта →
 * `workflowId`), правила — `publishedRules(workflowId)`. `rulesForNodeKind`
 * в рантайме не используется (оставлен под #38/тесты), вид берётся из
 * события, а у правки без смены вида — портом общей выборки (`self`).
 *
 * Тип записи и её стадия читаются портом общей выборки (`self`), маршрут типа
 * — репозиторием типов: модуль «Процессы» чужих таблиц не читает (I3).
 */
@Injectable()
export class RuleEventWriter {
  constructor(
    private readonly repo: WorkflowRulesRepository,
    private readonly queue: WorkflowRulesQueue,
    private readonly types: ProcessTypesRepository,
    private readonly workflows: WorkflowRepository,
    @Inject(CONDITION_RECORDS_READER) private readonly records: ConditionRecordsReader,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    private readonly logger: PinoLogger,
    @Optional()
    @Inject(FIELD_BINDING_TARGET_READER)
    private readonly bindingTargets?: FieldBindingTargetReader,
  ) {
    this.logger.setContext(RuleEventWriter.name);
  }

  async write(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.type === TASK_EVENTS.DELETED) {
      await this.writeCreatedSource(event);
      return;
    }
    const facts = factsOf(event);
    if (facts) {
      await this.writeRecord(event, facts);
      await this.writeCreatedSource(event);
      return;
    }
    const node = nodeFactsOf(event);
    if (node) {
      await this.writeNode(event, node);
      return;
    }
    if (event.type === REGISTRY_EVENTS.ROW_CREATED) {
      await this.writeRegistryRow(event, 'registry_row_created');
    } else if (event.type === REGISTRY_EVENTS.ROW_UPDATED) {
      await this.writeRegistryRow(event, 'registry_row_updated');
    } else if (event.type === REGISTRY_EVENTS.ROW_DELETED) {
      await this.writeRegistryRow(event, 'registry_row_deleted');
    }
  }

  /** Событие задачи/письма/проекта: правила маршрута её типа (#448, #856). */
  private async writeRecord(
    event: DomainEvent<Record<string, unknown>>,
    facts: RuleEventFacts,
  ): Promise<void> {
    const selection = await this.records.selection(
      { kind: facts.recordKind, id: facts.recordId },
      { kind: 'self' },
    );
    const record = selection.records[0];
    if (!record?.typeId) return;
    const workflowId =
      facts.recordKind === 'project'
        ? ((typeof this.workflows.findIdByOwner === 'function'
            ? await this.workflows.findIdByOwner(facts.recordId)
            : null) ??
          (await this.bindingTargets?.projectTypes())?.find((type) => type.id === record.typeId)
            ?.workflowId ??
          null)
        : await this.types.workflowIdOf(record.typeId).catch(() => null);
    if (!workflowId) return;
    const rules = await this.repo.publishedRules(workflowId);
    if (rules.length === 0) return;

    // Отметка «результат выдан» (#635, #557): триггер стреляет ТОЛЬКО при входе
    // из невыданной стадии в выданную (исключая cancelled/rejected; без отметок — closed/success).
    let resultIssued: boolean | undefined;
    const issued = async (): Promise<boolean> => {
      if (resultIssued === undefined) {
        if (!facts.stageId) {
          resultIssued = false;
        } else if (typeof this.workflows.findStages === 'function') {
          const stages = await this.workflows.findStages(workflowId);
          if (stages.length > 0) {
            const index = buildStageFlagIndex(stages);
            const toIssued = index.issuedStageIds.has(facts.stageId);
            const fromIssued =
              facts.fromStageId != null && index.issuedStageIds.has(facts.fromStageId);
            resultIssued = toIssued && !fromIssued;
          } else {
            const stage = await this.workflows.findStageById(facts.stageId);
            resultIssued =
              stage?.resultIssued === true &&
              stage.outcome !== 'cancelled' &&
              stage.outcome !== 'rejected';
          }
        } else {
          const stage = await this.workflows.findStageById(facts.stageId);
          resultIssued =
            stage?.resultIssued === true &&
            stage.outcome !== 'cancelled' &&
            stage.outcome !== 'rejected';
        }
      }
      return resultIssued;
    };

    const ruleIds: string[] = [];
    for (const rule of rules) {
      if (rule.enabled === false) continue;
      if (!(await matches(rule.event, facts, issued))) continue;
      ruleIds.push(rule.id);
    }
    // Одно задание на событие: воркер исполнит правила по порядку документа.
    const job: RuleJobData = {
      workflowId,
      ruleIds,
      recordKind: facts.recordKind,
      recordId: facts.recordId,
      eventId: event.id,
      ...(facts.createdEvent
        ? { eventRecord: { kind: 'task' as const, id: facts.createdEvent.taskId } }
        : {}),
    };
    await this.queue.enqueue(ruleIds.length === 0 ? [] : [job]);
  }

  /** Задача вошла в итог, вышла из него или была удалена (#463, BIZ-06.2):
   *  правила записи-источника, из которой задача создана шагом (`record_origins`).
   *  При удалении последнего открытого поручения (остались только закрытые) будим
   *  правила `created_closed`, чтобы сработало `all_assignments_done`. */
  private async writeCreatedSource(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = str(event.payload.taskId);
    if (!taskId) return;
    if (event.type === TASK_EVENTS.DELETED) {
      const origin = await this.origins.originOf(taskId);
      if (
        !origin ||
        (origin.kind !== 'letter' && origin.kind !== 'task' && origin.kind !== 'project')
      ) {
        return;
      }
      if (!this.origins.statsForSource) return;
      const stats = await this.origins.statsForSource(origin);
      // BIZ-06.2: остались живые поручения и все они уже закрыты → запускаем `created_closed`.
      if (stats.total === 0 || stats.closed < stats.total) return;
      await this.writeRecord(event, {
        recordKind: origin.kind,
        recordId: origin.id,
        created: false,
        stageId: null,
        changedFields: EMPTY_FIELDS,
        createdEvent: { kind: 'created_closed', taskId },
      });
      return;
    }
    if (event.type !== TASK_EVENTS.STAGE_CHANGED) return;
    const kind = closedChangeOf(event.payload);
    if (!kind) return;
    const origin = await this.origins.originOf(taskId);
    if (
      !origin ||
      (origin.kind !== 'letter' && origin.kind !== 'task' && origin.kind !== 'project')
    ) {
      return;
    }
    await this.writeRecord(event, {
      recordKind: origin.kind,
      recordId: origin.id,
      created: false,
      stageId: null,
      changedFields: EMPTY_FIELDS,
      createdEvent: { kind, taskId },
    });
  }

  /**
   * Событие папки (#448/#856): выбираем правила ТОЛЬКО из опубликованного маршрута
   * проекта, которому принадлежит эта папка (изоляция между типами проектов и
   * защита чужих/секретных проектов от кросс-маршрутного вмешательства).
   */
  private async writeNode(
    event: DomainEvent<Record<string, unknown>>,
    facts: NodeEventFacts,
  ): Promise<void> {
    const payloadProjectId = str(event.payload.projectId);
    const node = !facts.kindId || !payloadProjectId ? await this.nodeHostOf(facts.nodeId) : null;
    const kindId = facts.kindId ?? node?.kindId ?? null;
    const projectId = payloadProjectId ?? node?.projectId ?? null;
    if (!kindId || !projectId) return;
    const workflowId = await this.projectWorkflowIdOf(projectId);
    if (!workflowId) return;
    const rules = await this.repo.publishedRules(workflowId);
    const ruleIds = rules
      .filter((rule) => rule.enabled !== false && nodeEventMatches(rule.event, kindId, facts))
      .map((rule) => rule.id);
    if (ruleIds.length === 0) return;
    await this.queue.enqueue([
      {
        workflowId,
        ruleIds,
        recordKind: 'node' as const,
        recordId: facts.nodeId,
        eventId: event.id,
      },
    ]);
  }

  /** Вид и проект папки читаются портом общей выборки (`self`) без чтения чужих таблиц (I3). */
  private async nodeHostOf(
    nodeId: string,
  ): Promise<{ kindId: string | null; projectId: string | null } | null> {
    const { records } = await this.records.selection(
      { kind: 'node', id: nodeId },
      { kind: 'self' },
    );
    const rec = records[0];
    if (!rec) return null;
    return { kindId: rec.typeId ?? null, projectId: rec.projectId ?? null };
  }

  /** Маршрут проекта по `projectId`: сначала собственный экземпляр (`ownerId`), иначе маршрут типа (#38). */
  private async projectWorkflowIdOf(projectId: string): Promise<string | null> {
    if (typeof this.workflows.findIdByOwner === 'function') {
      const own = await this.workflows.findIdByOwner(projectId);
      if (own) return own;
    }
    const { records } = await this.records.selection(
      { kind: 'project', id: projectId },
      { kind: 'self' },
    );
    const typeId = records[0]?.typeId;
    if (!typeId || typeof this.bindingTargets?.projectTypes !== 'function') return null;
    const projectTypes = await this.bindingTargets.projectTypes();
    return projectTypes.find((t) => t.id === typeId)?.workflowId ?? null;
  }

  /** Событие строки реестра (#636): ищем правила указанного вида (`created`/`updated`/`deleted`)
   *  этого реестра во всех опубликованных маршрутах и ставим задания в очередь. */
  private async writeRegistryRow(
    event: DomainEvent<Record<string, unknown>>,
    eventKind: 'registry_row_created' | 'registry_row_updated' | 'registry_row_deleted',
  ): Promise<void> {
    const registryId = str(event.payload.registryId);
    const rowId = str(event.payload.rowId);
    if (!registryId || !rowId) return;
    const candidates = await this.repo.rulesForRegistry(registryId, eventKind);
    const byWorkflow = new Map<string, string[]>();
    for (const { workflowId, rule } of candidates) {
      if (rule.enabled === false) continue;
      const ruleIds = byWorkflow.get(workflowId);
      if (ruleIds) ruleIds.push(rule.id);
      else byWorkflow.set(workflowId, [rule.id]);
    }
    await this.queue.enqueue(
      [...byWorkflow].map(([workflowId, ruleIds]) => ({
        workflowId,
        ruleIds,
        recordKind: 'registry_row' as const,
        recordId: rowId,
        eventId: event.id,
      })),
    );
  }
}

/** Событие outbox → запись и её изменённые поля; null — событие не про
 *  запись задачи/письма. */
function factsOf(event: DomainEvent<Record<string, unknown>>): RuleEventFacts | null {
  const payload = event.payload;
  switch (event.type) {
    case TASK_EVENTS.CREATED:
    case TASK_EVENTS.STAGE_CHANGED:
    case TASK_EVENTS.UPDATED: {
      const recordId = str(payload.taskId);
      if (!recordId) return null;
      return {
        recordKind: 'task',
        recordId,
        created: event.type === TASK_EVENTS.CREATED,
        fromStageId: event.type === TASK_EVENTS.STAGE_CHANGED ? str(payload.fromStageId) : null,
        stageId: event.type === TASK_EVENTS.STAGE_CHANGED ? str(payload.toStageId) : null,
        changedFields: event.type === TASK_EVENTS.UPDATED ? taskFieldsOf(payload) : EMPTY_FIELDS,
      };
    }
    case CORRESPONDENCE_EVENTS.LETTER_RECEIVED:
    case CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED:
    case CORRESPONDENCE_EVENTS.LETTER_UPDATED: {
      const recordId = str(payload.letterId);
      if (!recordId) return null;
      return {
        recordKind: 'letter',
        recordId,
        created: event.type === CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
        fromStageId:
          event.type === CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED
            ? str(payload.fromStageId)
            : null,
        stageId:
          event.type === CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED ? str(payload.toStageId) : null,
        changedFields:
          event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED
            ? letterFieldsOf(payload)
            : EMPTY_FIELDS,
      };
    }
    case PROJECT_EVENTS.CREATED:
    case PROJECT_EVENTS.STAGE_CHANGED:
    case PROJECT_EVENTS.UPDATED: {
      const recordId = str(payload.projectId);
      if (!recordId) return null;
      return {
        recordKind: 'project',
        recordId,
        created: event.type === PROJECT_EVENTS.CREATED,
        fromStageId: event.type === PROJECT_EVENTS.STAGE_CHANGED ? str(payload.fromStageId) : null,
        stageId: event.type === PROJECT_EVENTS.STAGE_CHANGED ? str(payload.toStageId) : null,
        changedFields: event.type === PROJECT_EVENTS.UPDATED ? taskFieldsOf(payload) : EMPTY_FIELDS,
      };
    }
    default:
      return null;
  }
}

/** Вход в итог / выход из итога по событию смены стадии задачи (#463):
 *  итог — системное состояние `closed` (любой исход). */
function closedChangeOf(
  payload: Record<string, unknown>,
): 'created_closed' | 'created_reopened' | null {
  const from = str(payload.fromState);
  const to = str(payload.toState);
  if (to === 'closed' && from !== 'closed') return 'created_closed';
  if (from === 'closed' && to !== 'closed') return 'created_reopened';
  return null;
}

/** Изменённые ключи правки задачи: `fields` уже несёт `cf.<id>`, а значения
 *  атрибутов — ещё и `customFieldChanges` (страховка от старого эмиттера). */
function taskFieldsOf(payload: Record<string, unknown>): ReadonlySet<string> {
  const fields = new Set(strings(payload.fields));
  for (const change of Array.isArray(payload.customFieldChanges)
    ? (payload.customFieldChanges as Record<string, unknown>[])
    : []) {
    const fieldId = str(change.fieldId);
    if (fieldId) fields.add(`cf.${fieldId}`);
  }
  return fields;
}

/** Изменённые ключи правки письма: `changes[].field` (атрибуты — `cf.<id>`). */
function letterFieldsOf(payload: Record<string, unknown>): ReadonlySet<string> {
  const fields = new Set<string>();
  for (const change of Array.isArray(payload.changes)
    ? (payload.changes as Record<string, unknown>[])
    : []) {
    const field = str(change.field);
    if (field) fields.add(field);
  }
  return fields;
}

/** Событие outbox → папка и её изменённые поля; null — событие не про папку.
 *  Вид папки в `node_updated` есть только при смене вида (канон payload). */
function nodeFactsOf(event: DomainEvent<Record<string, unknown>>): NodeEventFacts | null {
  const payload = event.payload;
  switch (event.type) {
    case PROJECT_EVENTS.NODE_CREATED: {
      const nodeId = str(payload.nodeId);
      if (!nodeId) return null;
      return { nodeId, kindId: str(payload.kindId), created: true, changedFields: EMPTY_FIELDS };
    }
    case PROJECT_EVENTS.NODE_UPDATED: {
      const nodeId = str(payload.nodeId);
      if (!nodeId) return null;
      return {
        nodeId,
        kindId: str(payload.kindId),
        created: false,
        changedFields: nodeFieldsOf(payload),
      };
    }
    default:
      return null;
  }
}

/** Изменённые ключи правки папки: `fields` уже несёт `cf.<id>`, а значения
 *  атрибутов — ещё и `customFieldChanges` (канон ADR-0029). */
function nodeFieldsOf(payload: Record<string, unknown>): ReadonlySet<string> {
  const fields = new Set(strings(payload.fields));
  for (const change of Array.isArray(payload.customFieldChanges)
    ? (payload.customFieldChanges as Record<string, unknown>[])
    : []) {
    const fieldId = str(change.fieldId);
    if (fieldId) fields.add(`cf.${fieldId}`);
  }
  return fields;
}

/** Правило слушает это событие записи. */
async function matches(
  event: WorkflowRuleEvent,
  facts: RuleEventFacts,
  resultIssued: () => Promise<boolean>,
): Promise<boolean> {
  // «Созданная задача получила итог / вернулась в работу» (#463) — только у
  // события источника; обычные события записи эти правила не будят.
  if (event.kind === 'created_closed' || event.kind === 'created_reopened') {
    return facts.createdEvent?.kind === event.kind;
  }
  if (facts.createdEvent) return false;
  switch (event.kind) {
    case 'record_created':
      return facts.created;
    case 'stage_reached':
      return facts.stageId !== null && facts.stageId === event.stageId;
    case 'result_issued':
      return facts.stageId !== null && (await resultIssued());
    case 'field_changed':
      return facts.changedFields.has(event.field);
    default:
      // События папки/проекта (#38/#856) в маршруте задачи/письма не
      // публикуются — их ведёт отдельный путь (node_created/node_field_changed).
      return false;
  }
}

/** Правило слушает это событие папки: вид папки тот же (отбор уже сделан
 *  репозиторием), появление — у `node_created`, поле — среди изменённых. */
function nodeEventMatches(
  event: WorkflowRuleEvent,
  kindId: string,
  facts: NodeEventFacts,
): boolean {
  switch (event.kind) {
    case 'node_created':
      return facts.created && event.kindId === kindId;
    case 'node_field_changed':
      return !facts.created && event.kindId === kindId && facts.changedFields.has(event.field);
    default:
      return false;
  }
}

const handlerFor = (eventType: string) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly writer: RuleEventWriter) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.writer.write(event);
    }
  }
  return Handler;
};

@Injectable()
export class TaskCreatedRuleHandler extends handlerFor(TASK_EVENTS.CREATED) {}
@Injectable()
export class TaskStageChangedRuleHandler extends handlerFor(TASK_EVENTS.STAGE_CHANGED) {}
@Injectable()
export class TaskUpdatedRuleHandler extends handlerFor(TASK_EVENTS.UPDATED) {}
@Injectable()
export class TaskDeletedRuleHandler extends handlerFor(TASK_EVENTS.DELETED) {}
@Injectable()
export class LetterReceivedRuleHandler extends handlerFor(CORRESPONDENCE_EVENTS.LETTER_RECEIVED) {}
@Injectable()
export class LetterStageChangedRuleHandler extends handlerFor(
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
) {}
@Injectable()
export class LetterUpdatedRuleHandler extends handlerFor(CORRESPONDENCE_EVENTS.LETTER_UPDATED) {}
@Injectable()
export class ProjectCreatedRuleHandler extends handlerFor(PROJECT_EVENTS.CREATED) {}
@Injectable()
export class ProjectStageChangedRuleHandler extends handlerFor(PROJECT_EVENTS.STAGE_CHANGED) {}
@Injectable()
export class ProjectUpdatedRuleHandler extends handlerFor(PROJECT_EVENTS.UPDATED) {}
@Injectable()
export class NodeCreatedRuleHandler extends handlerFor(PROJECT_EVENTS.NODE_CREATED) {}
@Injectable()
export class NodeUpdatedRuleHandler extends handlerFor(PROJECT_EVENTS.NODE_UPDATED) {}
@Injectable()
export class RegistryRowCreatedRuleHandler extends handlerFor(REGISTRY_EVENTS.ROW_CREATED) {}
@Injectable()
export class RegistryRowUpdatedRuleHandler extends handlerFor(REGISTRY_EVENTS.ROW_UPDATED) {}
@Injectable()
export class RegistryRowDeletedRuleHandler extends handlerFor(REGISTRY_EVENTS.ROW_DELETED) {}
