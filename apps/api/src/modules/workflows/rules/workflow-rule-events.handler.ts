import { Inject, Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type WorkflowRuleEvent,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  CONDITION_RECORDS_READER,
  type ConditionRecordsReader,
} from '../../custom-fields/ports/condition-records.port.js';
import { ProcessTypesRepository } from '../types/process-types.repository.js';
import { WorkflowRepository } from '../workflow/workflow.repository.js';
import { WorkflowRulesQueue, type RuleJobData } from './workflow-rules.queue.js';
import { WorkflowRulesRepository } from './workflow-rules.repository.js';

/** Что событие outbox говорит о записи-хозяине правила. */
interface RuleEventFacts {
  recordKind: 'task' | 'letter';
  recordId: string;
  /** Создание записи (`record_created`). */
  created: boolean;
  /** Целевая стадия события смены стадии (`stage_reached`, `result_issued`). */
  stageId: string | null;
  /** Изменённые ключи полей правки (`field_changed`): `cf.<id>`. */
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
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RuleEventWriter.name);
  }

  async write(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const facts = factsOf(event);
    if (!facts) return;
    const selection = await this.records.selection(
      { kind: facts.recordKind, id: facts.recordId },
      { kind: 'self' },
    );
    const record = selection.records[0];
    if (!record?.typeId) return;
    const workflowId = await this.types.workflowIdOf(record.typeId).catch(() => null);
    if (!workflowId) return;
    const rules = await this.repo.publishedRules(workflowId);
    if (rules.length === 0) return;

    // Отметка «результат выдан» целевой стадии — один запрос на событие и
    // только если такое правило в маршруте есть.
    let resultIssued: boolean | undefined;
    const issued = async (): Promise<boolean> => {
      if (resultIssued === undefined) {
        const stage = facts.stageId ? await this.workflows.findStageById(facts.stageId) : null;
        resultIssued = stage?.resultIssued === true;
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
    };
    await this.queue.enqueue(ruleIds.length === 0 ? [] : [job]);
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
        stageId:
          event.type === CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED ? str(payload.toStageId) : null,
        changedFields:
          event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED
            ? letterFieldsOf(payload)
            : EMPTY_FIELDS,
      };
    }
    default:
      return null;
  }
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

/** Правило слушает это событие записи. */
async function matches(
  event: WorkflowRuleEvent,
  facts: RuleEventFacts,
  resultIssued: () => Promise<boolean>,
): Promise<boolean> {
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
      // Проектные события (#38/#856) в маршруте задачи/письма не публикуются.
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
export class LetterReceivedRuleHandler extends handlerFor(CORRESPONDENCE_EVENTS.LETTER_RECEIVED) {}
@Injectable()
export class LetterStageChangedRuleHandler extends handlerFor(
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
) {}
@Injectable()
export class LetterUpdatedRuleHandler extends handlerFor(CORRESPONDENCE_EVENTS.LETTER_UPDATED) {}
