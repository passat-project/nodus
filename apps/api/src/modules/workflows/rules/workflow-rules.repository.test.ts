import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  RuleRunDuplicateError,
  WorkflowRulesRepository,
  type RuleRunWrite,
} from './workflow-rules.repository.js';

/** Таблицы правил процесса (#448): разбор опубликованного документа,
 *  журнал запусков и состояние вне документа — мок-Prisma. */

const WF = '00000000-0000-4000-8000-0000000000f1';
const OTHER_WF = '00000000-0000-4000-8000-0000000000f2';
const RULE = '00000000-0000-4000-8000-0000000000a1';
const KIND = '00000000-0000-4000-8000-0000000000c1';
const RECORD = '00000000-0000-4000-8000-0000000000b1';
const EVENT = '00000000-0000-4000-8000-0000000000e1';

const rule = (patch: Record<string, unknown> = {}) => ({
  id: RULE,
  name: 'Напомнить о сроке',
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [],
  onAutomation: false,
  ...patch,
});

const run = (patch: Partial<RuleRunWrite> = {}): RuleRunWrite => ({
  workflowId: WF,
  ruleId: RULE,
  recordKind: 'task',
  recordId: RECORD,
  eventId: EVENT,
  status: 'done',
  reason: null,
  report: [],
  ...patch,
});

function harness() {
  const prisma = {
    workflow: {
      findUnique: vi.fn(async () => ({ rules: [rule()] })),
      findMany: vi.fn(async () => [{ id: WF, rules: [rule()] }]),
    },
    event: { findUnique: vi.fn(async () => ({ payload: { via: null } })) },
    workflowRuleRun: {
      findUnique: vi.fn(async () => ({ id: 'run-1' })),
      create: vi.fn(async () => ({})),
      findMany: vi.fn(async () => []),
    },
    workflowRuleState: {
      findUnique: vi.fn(async () => ({ ruleId: RULE, failures: 2, disabledAt: null })),
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({ failures: 3 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return { prisma, repository: new WorkflowRulesRepository(prisma as never) };
}

describe('WorkflowRulesRepository — опубликованные правила (#448)', () => {
  it('правила документа по порядку; битое правило пропускается, а не роняет чтение', async () => {
    const { prisma, repository } = harness();
    prisma.workflow.findUnique.mockResolvedValue({
      rules: [rule(), { id: 'не-uuid', name: 'Битое' }, rule({ id: OTHER_WF, name: 'Второе' })],
    } as never);

    const rules = await repository.publishedRules(WF);

    expect(rules.map((entry) => entry.name)).toEqual(['Напомнить о сроке', 'Второе']);
  });

  it('раздел не массив (старый документ) — пусто; транзакция читает её клиента', async () => {
    const { prisma, repository } = harness();
    prisma.workflow.findUnique.mockResolvedValue({ rules: null } as never);
    await expect(repository.publishedRules(WF)).resolves.toEqual([]);

    const tx = { workflow: { findUnique: vi.fn(async () => ({ rules: [rule()] })) } };
    await expect(repository.publishedRules(WF, tx as never)).resolves.toHaveLength(1);
  });

  it('правила событий папки вида: маршрут ищется по правилу, порядок — документ', async () => {
    const { prisma, repository } = harness();
    prisma.workflow.findMany.mockResolvedValue([
      {
        id: WF,
        rules: [
          rule({ event: { kind: 'node_created', kindId: KIND } }),
          rule({ id: OTHER_WF, event: { kind: 'record_created' } }),
        ],
      },
      {
        id: OTHER_WF,
        rules: [
          rule({
            event: {
              kind: 'node_field_changed',
              kindId: KIND,
              field: 'cf.00000000-0000-4000-8000-0000000000d1',
            },
          }),
        ],
      },
    ] as never);

    const found = await repository.rulesForNodeKind(KIND);

    expect(found.map((entry) => entry.workflowId)).toEqual([WF, OTHER_WF]);
    expect(prisma.workflow.findMany).toHaveBeenCalledWith({
      where: { publishedAt: { not: null }, ownerId: null },
      select: { id: true, rules: true },
      orderBy: { id: 'asc' },
    });
  });
});

describe('WorkflowRulesRepository — журнал и состояние (#448)', () => {
  it('событие-источник: строка есть — payload, нет — null', async () => {
    const { prisma, repository } = harness();

    await expect(repository.eventPayload(EVENT)).resolves.toEqual({ via: null });
    prisma.event.findUnique.mockResolvedValue({ payload: null } as never);
    await expect(repository.eventPayload(EVENT)).resolves.toEqual({});
    prisma.event.findUnique.mockResolvedValue(null as never);
    await expect(repository.eventPayload(EVENT)).resolves.toBeNull();
  });

  it('дедуп запуска: ключ правило × запись × событие', async () => {
    const { prisma, repository } = harness();

    await expect(repository.findRun(RULE, RECORD, EVENT)).resolves.toEqual({ id: 'run-1' });
    expect(prisma.workflowRuleRun.findUnique).toHaveBeenCalledWith({
      where: { ruleId_recordId_eventId: { ruleId: RULE, recordId: RECORD, eventId: EVENT } },
      select: { id: true },
    });
  });

  it('запись запуска: причина null — DbNull, отчёт — JSON', async () => {
    const { prisma, repository } = harness();
    const report = [{ step: '1', kind: 'notify', skipped: false, records: [] }];

    await repository.insertRun(prisma as never, run({ report }));

    expect(prisma.workflowRuleRun.create).toHaveBeenCalledWith({
      data: {
        workflowId: WF,
        ruleId: RULE,
        recordKind: 'task',
        recordId: RECORD,
        eventId: EVENT,
        status: 'done',
        reason: Prisma.DbNull,
        report,
      },
    });
  });

  it('уникальный ключ уже занят — RuleRunDuplicateError (гонка двух заданий)', async () => {
    const { prisma, repository } = harness();
    prisma.workflowRuleRun.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(repository.insertRun(prisma as never, run())).rejects.toBeInstanceOf(
      RuleRunDuplicateError,
    );
  });

  it('прочие ошибки записи не глотаются', async () => {
    const { prisma, repository } = harness();
    const boom = new Error('boom');
    prisma.workflowRuleRun.create.mockRejectedValue(boom);

    await expect(repository.insertRun(prisma as never, run())).rejects.toBe(boom);
  });

  it('журнал правила: последние запуски по убыванию', async () => {
    const { prisma, repository } = harness();

    await repository.runs(WF, RULE, 20);
    expect(prisma.workflowRuleRun.findMany).toHaveBeenCalledWith({
      where: { workflowId: WF, ruleId: RULE },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: expect.objectContaining({ id: true, reason: true, report: true }) as unknown,
    });
  });

  it('состояние: одно правило, все правила маршрута и сброс', async () => {
    const { prisma, repository } = harness();

    await expect(repository.stateOf(WF, RULE)).resolves.toMatchObject({ failures: 2 });
    await repository.statesOf(WF);
    expect(prisma.workflowRuleState.findMany).toHaveBeenCalledWith({
      where: { workflowId: WF },
      orderBy: { ruleId: 'asc' },
      select: { ruleId: true, failures: true, disabledAt: true },
    });

    await repository.resetState(prisma as never, WF, RULE);
    expect(prisma.workflowRuleState.updateMany).toHaveBeenCalledWith({
      where: { workflowId: WF, ruleId: RULE },
      data: { failures: 0, disabledAt: null },
    });
  });

  it('сбой правила: счётчик подряд и автоотключение', async () => {
    const { prisma, repository } = harness();

    await expect(repository.incrementFailures(prisma as never, WF, RULE)).resolves.toBe(3);
    expect(prisma.workflowRuleState.upsert).toHaveBeenCalledWith({
      where: { workflowId_ruleId: { workflowId: WF, ruleId: RULE } },
      create: { workflowId: WF, ruleId: RULE, failures: 1 },
      update: { failures: { increment: 1 } },
      select: { failures: true },
    });

    const at = new Date('2026-11-20T10:00:00.000Z');
    await repository.disable(prisma as never, WF, RULE, at);
    expect(prisma.workflowRuleState.updateMany).toHaveBeenLastCalledWith({
      where: { workflowId: WF, ruleId: RULE },
      data: { disabledAt: at },
    });
  });
});
