import { Injectable, Logger } from '@nestjs/common';
import {
  workflowRuleSchema,
  type WorkflowRule,
  type WorkflowRuleEvent,
  type WorkflowRuleRunReason,
  type WorkflowRuleRunStatus,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Строка журнала запусков правила (#448). */
export interface RuleRunRow {
  id: string;
  workflowId: string;
  ruleId: string;
  recordKind: string;
  recordId: string;
  eventId: string;
  status: string;
  reason: unknown;
  report: unknown;
  createdAt: Date;
}

/** Состояние правила вне документа: сбои подряд и автоотключение. */
export interface RuleStateRow {
  ruleId: string;
  failures: number;
  disabledAt: Date | null;
}

/** Запись запуска: итог правила и что сделали шаги. */
export interface RuleRunWrite {
  workflowId: string;
  ruleId: string;
  recordKind: 'task' | 'letter' | 'project' | 'node' | 'registry_row';
  recordId: string;
  eventId: string;
  status: WorkflowRuleRunStatus;
  reason: WorkflowRuleRunReason | null;
  /** `StepReportEntry[]` — имена записей гидрирует чтение журнала. */
  report: readonly unknown[];
}

/** Правило, слушающее события папки вида: маршрут нужен для задания и
 *  журнала (правило живёт в документе маршрута). */
export interface NodeKindRule {
  workflowId: string;
  rule: WorkflowRule;
}

const RUN_COLUMNS = {
  id: true,
  workflowId: true,
  ruleId: true,
  recordKind: true,
  recordId: true,
  eventId: true,
  status: true,
  reason: true,
  report: true,
  createdAt: true,
} as const;

/**
 * Запуск по ключу `rule × запись × событие` уже записан — гонка двух заданий
 * одного события. Маркер для воркера: транзакция шагов откатывается целиком,
 * второго запуска и счёта сбоя нет (дедуп ДО эффектов, unified-model §7).
 */
export class RuleRunDuplicateError extends Error {
  constructor() {
    super('Rule run is already recorded');
    this.name = 'RuleRunDuplicateError';
  }
}

/** Нарушение уникального ключа запуска (P2002) — тот же дубль. */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Таблицы правил процесса (#448): опубликованный раздел `workflows.rules`,
 * журнал запусков и состояние вне документа. Единственная точка доступа к
 * этим таблицам (patterns.md); правила разбираются общей схемой контракта —
 * битое правило пропускается с warn, а не роняет обработчик события и
 * карточку журнала.
 */
@Injectable()
export class WorkflowRulesRepository {
  private readonly logger = new Logger(WorkflowRulesRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Опубликованные правила маршрута — по порядку документа (sortOrder — это
   *  порядок массива: правила документа, не отдельная колонка). */
  async publishedRules(workflowId: string, tx?: TransactionClient): Promise<WorkflowRule[]> {
    const row = await (tx ?? this.prisma).workflow.findUnique({
      where: { id: workflowId },
      select: { rules: true },
    });
    return this.parseRules(row?.rules, workflowId);
  }

  /** Правила событий папки вида V (#448/#38): опубликованные документы, в
   *  правилах которых есть `node_created`/`node_field_changed` этого вида.
   *  Правило папки живёт в маршруте схемы проекта (документ «Процессов»),
   *  поэтому маршрут ищется по правилу, а не по типу записи; публикация
   *  задачи/письма такие события пока отвергает — в проде список пуст до #38,
   *  движок и тесты работают уже сейчас. Порядок — документ маршрута. */
  async rulesForNodeKind(kindId: string, tx?: TransactionClient): Promise<NodeKindRule[]> {
    const rows = await (tx ?? this.prisma).workflow.findMany({
      where: { publishedAt: { not: null }, ownerId: null },
      select: { id: true, rules: true },
      orderBy: { id: 'asc' },
    });
    const found: NodeKindRule[] = [];
    for (const row of rows) {
      for (const rule of this.parseRules(row.rules, row.id)) {
        if (nodeKindIdOf(rule.event) === kindId) found.push({ workflowId: row.id, rule });
      }
    }
    return found;
  }

  /** Правила, слушающие указанное событие строк реестра (`created` / `updated` / `deleted`, #636). */
  async rulesForRegistry(
    registryId: string,
    eventKind: 'registry_row_created' | 'registry_row_updated' | 'registry_row_deleted',
    tx?: TransactionClient,
  ): Promise<NodeKindRule[]> {
    const rows = await (tx ?? this.prisma).workflow.findMany({
      where: { publishedAt: { not: null }, ownerId: null },
      select: { id: true, rules: true },
      orderBy: { id: 'asc' },
    });
    const found: NodeKindRule[] = [];
    for (const row of rows) {
      for (const rule of this.parseRules(row.rules, row.id)) {
        if (rule.event.kind === eventKind && rule.event.registryId === registryId) {
          found.push({ workflowId: row.id, rule });
        }
      }
    }
    return found;
  }

  /** Событие-источник запуска: отметка `payload.via` и факт существования
   *  строки (retention чистит старые события — запускать нечего). */
  async eventPayload(eventId: string): Promise<Record<string, unknown> | null> {
    const row = await this.prisma.event.findUnique({
      where: { id: eventId },
      select: { payload: true },
    });
    if (!row) return null;
    return (row.payload ?? {}) as Record<string, unknown>;
  }

  /** Запуск по ключу (rule_id, record_id, event_id) — дедуп повтора. */
  async findRun(
    ruleId: string,
    recordId: string,
    eventId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string } | null> {
    return (tx ?? this.prisma).workflowRuleRun.findUnique({
      where: { ruleId_recordId_eventId: { ruleId, recordId, eventId } },
      select: { id: true },
    });
  }

  /** Запись запуска: уникальный ключ защищает от гонки двух заданий. Строку
   *  уже вставило другое задание — `RuleRunDuplicateError`: транзакция шагов
   *  откатывается (дедуп до эффектов, а не после них). */
  async insertRun(tx: TransactionClient, run: RuleRunWrite): Promise<void> {
    try {
      await tx.workflowRuleRun.create({
        data: {
          workflowId: run.workflowId,
          ruleId: run.ruleId,
          recordKind: run.recordKind,
          recordId: run.recordId,
          eventId: run.eventId,
          status: run.status,
          reason: run.reason === null ? Prisma.DbNull : (run.reason as Prisma.InputJsonValue),
          report: run.report as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new RuleRunDuplicateError();
      throw error;
    }
  }

  /** Последние запуски правила — для журнала «почему не сработало». */
  async runs(workflowId: string, ruleId: string, limit: number): Promise<RuleRunRow[]> {
    return this.prisma.workflowRuleRun.findMany({
      where: { workflowId, ruleId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: RUN_COLUMNS,
    });
  }

  async stateOf(
    workflowId: string,
    ruleId: string,
    tx?: TransactionClient,
  ): Promise<RuleStateRow | null> {
    return (tx ?? this.prisma).workflowRuleState.findUnique({
      where: { workflowId_ruleId: { workflowId, ruleId } },
      select: { ruleId: true, failures: true, disabledAt: true },
    });
  }

  /** Состояния всех правил маршрута (список «отключено после сбоев»). */
  async statesOf(workflowId: string): Promise<RuleStateRow[]> {
    return this.prisma.workflowRuleState.findMany({
      where: { workflowId },
      orderBy: { ruleId: 'asc' },
      select: { ruleId: true, failures: true, disabledAt: true },
    });
  }

  /** Сбой правила: счётчик подряд увеличивается и возвращается. */
  async incrementFailures(
    tx: TransactionClient,
    workflowId: string,
    ruleId: string,
  ): Promise<number> {
    const row = await tx.workflowRuleState.upsert({
      where: { workflowId_ruleId: { workflowId, ruleId } },
      create: { workflowId, ruleId, failures: 1 },
      update: { failures: { increment: 1 } },
      select: { failures: true },
    });
    return row.failures;
  }

  /** Автоотключение после серии сбоев подряд. */
  async disable(
    tx: TransactionClient,
    workflowId: string,
    ruleId: string,
    at: Date,
  ): Promise<void> {
    await tx.workflowRuleState.updateMany({
      where: { workflowId, ruleId },
      data: { disabledAt: at },
    });
  }

  /** Успешный запуск и ручное включение сбрасывают серию сбоев. */
  async resetState(tx: TransactionClient, workflowId: string, ruleId: string): Promise<void> {
    await tx.workflowRuleState.updateMany({
      where: { workflowId, ruleId },
      data: { failures: 0, disabledAt: null },
    });
  }

  /** Разбор опубликованного раздела `rules` общей схемой контракта: битое
   *  правило пропускается с warn (чужой документ не роняет чтение), порядок
   *  массива — порядок документа. */
  private parseRules(raw: unknown, workflowId: string): WorkflowRule[] {
    if (!Array.isArray(raw)) return [];
    const rules: WorkflowRule[] = [];
    for (const item of raw) {
      const parsed = workflowRuleSchema.safeParse(item);
      if (!parsed.success) {
        this.logger.warn(
          { workflowId, err: parsed.error },
          'Правило маршрута не проходит схему — пропущено',
        );
        continue;
      }
      rules.push(parsed.data);
    }
    return rules;
  }
}

/** Вид папки, которым правило слушает события дерева (`node_created` /
 *  `node_field_changed`); null — событие не про папку. */
function nodeKindIdOf(event: WorkflowRuleEvent): string | null {
  return event.kind === 'node_created' || event.kind === 'node_field_changed' ? event.kindId : null;
}
