/* eslint-disable nodus-internal/max-lines-warn -- воркер правил (#448): дедуп, пропуски, успех, сбой, автоотключение и порядок правил события — один сценарий запуска */
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  RULE_LIMITS,
  WORKFLOW_EVENTS,
  type WorkflowRule,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { WorkflowRulesWorker } from './workflow-rules.worker.js';
import type { RuleJobData } from './workflow-rules.queue.js';
import { RuleRunDuplicateError } from './workflow-rules.repository.js';

/** Юнит-сценарии воркера правил (#448): дедуп запуска, пропуски (выключено,
 *  автоматика, цепочка правил, условие), успех, сбой и автоотключение после
 *  серии сбоев, порядок правил одного события. Воркер берёт шаги и условия из
 *  общего исполнителя — здесь он подменён, чтобы проверять только порядок
 *  решений и записи журнала. */

const WORKFLOW = '00000000-0000-4000-8000-0000000000f1';
const RECORD = '00000000-0000-4000-8000-0000000000a1';
const EVENT = '00000000-0000-4000-8000-0000000000e1';
const OWNER = '00000000-0000-4000-8000-0000000000b1';

const DATA: RuleJobData = {
  workflowId: WORKFLOW,
  ruleIds: ['r1'],
  recordKind: 'task',
  recordId: RECORD,
  eventId: EVENT,
};

const rule = (extra: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id: 'r1',
  name: 'Правило',
  enabled: true,
  ownerId: OWNER,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [
    {
      kind: 'post_message',
      condition: null,
      to: 'record_chat',
      text: { kind: 'text', text: 'Привет' },
    },
  ],
  onAutomation: false,
  ...extra,
});

function makeWorker(
  opts: {
    rule?: WorkflowRule | undefined;
    rules?: WorkflowRule[];
    payload?: Record<string, unknown>;
    projectVisible?: boolean;
    omitProjectPorts?: boolean;
    ownerPermissions?: string[];
    ownerActive?: boolean;
  } = {},
) {
  const inserted: Record<string, unknown>[] = [];
  const repo = {
    findRun: vi.fn(async () => null),
    eventPayload: vi.fn(async () => opts.payload ?? {}),
    publishedRules: vi.fn(async () => opts.rules ?? [opts.rule ?? rule()]),
    stateOf: vi.fn(async () => null),
    insertRun: vi.fn(async (_tx: unknown, run: Record<string, unknown>) => {
      inserted.push(run);
    }),
    resetState: vi.fn(async () => undefined),
    incrementFailures: vi.fn(async () => 1),
    disable: vi.fn(async () => undefined),
  };
  // Подпись — как у настоящего исполнителя шагов: тесты читают транзакцию и
  // контекст вызова, реализация их не использует.
  type StepRunMock = (
    tx: unknown,
    steps: unknown,
    ctx: unknown,
  ) => Promise<{ step: string; kind: string; skipped: boolean; records: unknown[] }[]>;
  const steps = {
    run: vi.fn<StepRunMock>(async () => [
      { step: '1', kind: 'post_message', skipped: false, records: [] },
    ]),
  };
  const conditions = { runtime: vi.fn(async () => ({ conditionPasses: vi.fn(async () => true) })) };
  const events = { emit: vi.fn(async () => undefined) };
  const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
  // Каждый запуск — своя транзакция: маркер транзакции в моке разный.
  let txSeq = 0;
  const txRunner = {
    run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ tx: ++txSeq })),
  };
  const projects = {
    refsFor: vi.fn(async (_actor: unknown, ids: readonly string[]) =>
      opts.projectVisible === false ? [] : ids.map((id) => ({ id, name: 'Проект' })),
    ),
    numberContext: vi.fn(async (_p: readonly string[], nodeIds: readonly string[]) => ({
      projects: [],
      nodes: nodeIds.map((id) => ({
        id,
        projectId: '00000000-0000-4000-8000-000000000555',
        name: 'Папка',
      })),
    })),
  };
  const roles = { effectivePermissions: vi.fn(async () => opts.ownerPermissions ?? []) };
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
      opts.ownerActive === false ? [] : [...ids],
    ),
  };
  const tasks = {
    visibleFor: vi.fn(async () => true),
  };
  const letters = {
    visibleFor: vi.fn(async () => true),
  };
  const registries = {
    rowVisibleFor: vi.fn(async () => true),
    canViewRegistry: vi.fn(async () => true),
    lockRow: vi.fn(async () => undefined),
  };
  const worker = new WorkflowRulesWorker(
    repo as never,
    txRunner as never,
    conditions as never,
    steps as never,
    { execute: vi.fn(), lock: vi.fn(async () => undefined) } as never,
    events as never,
    logger as never,
    ...(opts.omitProjectPorts
      ? []
      : [
          projects as never,
          roles as never,
          profiles as never,
          tasks as never,
          letters as never,
          registries as never,
        ]),
  );
  return { worker, repo, steps, conditions, events, txRunner, inserted, logger };
}

/** Статусы задания события — по правилам, в порядке исполнения. */
async function statuses(worker: WorkflowRulesWorker, data: RuleJobData = DATA) {
  return (await worker.run(data)).map((outcome) => outcome.status);
}

describe('WorkflowRulesWorker (#448)', () => {
  it('повтор задания при существующем запуске — выход без действий', async () => {
    const made = makeWorker();
    made.repo.findRun.mockResolvedValueOnce({ id: 'run-1' } as never);
    expect(await statuses(made.worker)).toEqual(['duplicate']);
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.repo.insertRun).not.toHaveBeenCalled();
  });

  it('правило выключено в документе — пропуск «disabled»', async () => {
    const made = makeWorker({ rule: rule({ enabled: false }) });
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.inserted[0]).toMatchObject({
      status: 'skipped',
      reason: { kind: 'disabled' },
    });
  });

  it('правило автоотключено — пропуск «disabled»', async () => {
    const made = makeWorker();
    made.repo.stateOf.mockResolvedValueOnce({
      ruleId: 'r1',
      failures: 5,
      disabledAt: new Date(),
    } as never);
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.inserted[0]).toMatchObject({ reason: { kind: 'disabled' } });
  });

  it('изменение от кнопки или правила при onAutomation=false — пропуск «automation»', async () => {
    const made = makeWorker({ payload: { via: { kind: 'rule', ruleId: 'r2' } } });
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.inserted[0]).toMatchObject({ reason: { kind: 'automation' } });
  });

  it('изменение от автоматики при onAutomation=true — выполняется', async () => {
    const made = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'step' } },
    });
    expect(await statuses(made.worker)).toEqual(['done']);
    expect(made.steps.run).toHaveBeenCalledOnce();
  });

  it('цепочка правил длиннее RULE_LIMITS.chain — пропуск «chain», шаги не выполняются', async () => {
    const made = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'rule', ruleId: 'r2', chain: RULE_LIMITS.chain } },
    });
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.inserted[0]).toMatchObject({
      status: 'skipped',
      reason: { kind: 'chain' },
    });
  });

  it('глубина цепочки передаётся шагам: событие от правила +1, событие человека — 1', async () => {
    const chained = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'rule', ruleId: 'r2', chain: 2 } },
    });
    expect(await statuses(chained.worker)).toEqual(['done']);
    expect(chained.steps.run).toHaveBeenCalledWith(
      expect.anything(),
      rule().steps,
      expect.objectContaining({ chain: 3 }),
    );

    const human = makeWorker();
    expect(await statuses(human.worker)).toEqual(['done']);
    expect(human.steps.run).toHaveBeenCalledWith(
      expect.anything(),
      rule().steps,
      expect.objectContaining({ chain: 1 }),
    );
  });

  it('непройденное условие — пропуск с номером условия, шаги не выполняются', async () => {
    const made = makeWorker({
      rule: rule({
        conditions: [
          { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } },
          { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } },
        ],
      }),
    });
    made.conditions.runtime.mockResolvedValueOnce({
      conditionPasses: vi.fn(async () => false),
    } as never);
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.inserted[0]).toMatchObject({
      status: 'skipped',
      reason: { kind: 'condition', index: 0 },
    });
  });

  it('успех: журнал «done» с отчётом шагов и сброс серии сбоев', async () => {
    const made = makeWorker();
    expect(await statuses(made.worker)).toEqual(['done']);
    expect(made.inserted[0]).toMatchObject({
      workflowId: WORKFLOW,
      ruleId: 'r1',
      recordKind: 'task',
      recordId: RECORD,
      eventId: EVENT,
      status: 'done',
      reason: null,
    });
    expect(made.inserted[0]!.report).toEqual([
      { step: '1', kind: 'post_message', skipped: false, records: [] },
    ]);
    expect(made.repo.resetState).toHaveBeenCalledWith(expect.anything(), WORKFLOW, 'r1');
  });

  it('ошибка шага: журнал «failed» с деталями отказа, счётчик сбоев +1', async () => {
    const made = makeWorker();
    const details = { step: '1', stepKind: 'post_message', reason: 'record_unsupported' };
    made.steps.run.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, 'Step 1 failed', details),
    );
    expect(await statuses(made.worker)).toEqual(['failed']);
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'step', details },
    });
    expect(made.repo.incrementFailures).toHaveBeenCalledWith(expect.anything(), WORKFLOW, 'r1');
    expect(made.repo.disable).not.toHaveBeenCalled();
    expect(made.events.emit).not.toHaveBeenCalled();
  });

  it('ошибка вне домена: в журнал нейтральный текст, полный — только в лог (#448)', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(new Error('relation "tasks" does not exist'));

    expect(await statuses(made.worker)).toEqual(['failed']);

    // Внутренняя ошибка не выносит наружу SQL/пути/тексты драйверов.
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'error', message: 'internal error' },
    });
    expect(JSON.stringify(made.inserted[0])).not.toContain('does not exist');
    const logged = made.logger.error.mock.calls[0]![0] as { err: Error };
    expect(logged.err.message).toBe('relation "tasks" does not exist');
  });

  it('отказ домена остаётся в журнале своей формулировкой (#448)', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_TRANSITION_BLOCKED, 'Collective button needs people', {
        reasons: [],
      }),
    );

    expect(await statuses(made.worker)).toEqual(['failed']);
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'error', message: 'Collective button needs people' },
    });
  });

  it('пятый сбой подряд — автоотключение и событие workflow.rule_disabled', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(new Error('boom'));
    made.repo.incrementFailures.mockResolvedValueOnce(5);
    expect(await statuses(made.worker)).toEqual(['failed']);
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'error', message: 'internal error' },
    });
    expect(made.repo.disable).toHaveBeenCalledWith(
      expect.anything(),
      WORKFLOW,
      'r1',
      expect.any(Date),
    );
    expect(made.events.emit).toHaveBeenCalledWith(
      expect.anything(),
      WORKFLOW_EVENTS.RULE_DISABLED,
      { workflowId: WORKFLOW, ruleId: 'r1', ruleName: 'Правило', ownerId: OWNER },
      expect.objectContaining({ aggregateType: 'workflow', aggregateId: WORKFLOW }),
    );
  });

  it('актор — владелец правила (прав нет); без владельца — системный актор', async () => {
    const owned = makeWorker();
    await owned.worker.run(DATA);
    expect(owned.conditions.runtime).toHaveBeenCalledWith(
      expect.anything(),
      { kind: 'task', id: RECORD },
      { id: OWNER, permissions: [] },
      { trustHost: true },
    );
    const system = makeWorker({ rule: rule({ ownerId: null }) });
    await system.worker.run(DATA);
    expect(system.conditions.runtime).toHaveBeenCalledWith(
      expect.anything(),
      { kind: 'task', id: RECORD },
      { id: '00000000-0000-0000-0000-000000000000', permissions: [] },
      { trustHost: true },
    );
  });

  it('гонка заданий: запуск уже записан — «дубль» без счёта сбоя и без второй строки', async () => {
    const made = makeWorker();
    made.repo.insertRun.mockRejectedValueOnce(new RuleRunDuplicateError());
    expect(await statuses(made.worker)).toEqual(['duplicate']);
    // Транзакция шагов откатилась: сбоя нет, серия не сброшена, строка одна.
    expect(made.repo.incrementFailures).not.toHaveBeenCalled();
    expect(made.repo.resetState).not.toHaveBeenCalled();
    expect(made.inserted).toEqual([]);
  });

  it('сбой шага при уже записанном запуске — «дубль», а не сбой', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(new Error('boom'));
    made.repo.insertRun.mockRejectedValueOnce(new RuleRunDuplicateError());
    expect(await statuses(made.worker)).toEqual(['duplicate']);
    expect(made.repo.incrementFailures).not.toHaveBeenCalled();
  });

  it('правила события — по порядку документа, каждое в своей транзакции', async () => {
    const made = makeWorker({ rules: [rule({ id: 'r1' }), rule({ id: 'r2' })] });
    const data: RuleJobData = { ...DATA, ruleIds: ['r1', 'r2'] };

    const outcomes = await made.worker.run(data);

    expect(outcomes).toEqual([
      { ruleId: 'r1', status: 'done' },
      { ruleId: 'r2', status: 'done' },
    ]);
    expect(made.steps.run).toHaveBeenCalledTimes(2);
    // Каждое правило — своя транзакция шагов (маркер в моке разный).
    const transactions = made.steps.run.mock.calls.map((call) => call[0]);
    expect(transactions[0]).not.toEqual(transactions[1]);
    expect(made.inserted.map((row) => [row.ruleId, row.status])).toEqual([
      ['r1', 'done'],
      ['r2', 'done'],
    ]);
  });

  it('сбой одного правила не останавливает следующие правила события', async () => {
    const made = makeWorker({ rules: [rule({ id: 'r1' }), rule({ id: 'r2' })] });
    const data: RuleJobData = { ...DATA, ruleIds: ['r1', 'r2'] };
    made.steps.run.mockRejectedValueOnce(new Error('boom'));

    const outcomes = await made.worker.run(data);

    expect(outcomes).toEqual([
      { ruleId: 'r1', status: 'failed' },
      { ruleId: 'r2', status: 'done' },
    ]);
    // У r2 был свой дедуп и свой журнал: транзакция r1 не утащила его с собой.
    expect(made.repo.findRun).toHaveBeenCalledWith('r1', RECORD, EVENT);
    expect(made.repo.findRun).toHaveBeenCalledWith('r2', RECORD, EVENT);
    expect(made.inserted.map((row) => [row.ruleId, row.status])).toEqual([
      ['r1', 'failed'],
      ['r2', 'done'],
    ]);
  });

  it('событие вычищено (payload нет) — все правила «дубль», шагов нет', async () => {
    const made = makeWorker({ rules: [rule({ id: 'r1' }), rule({ id: 'r2' })] });
    made.repo.eventPayload.mockResolvedValueOnce(null as never);
    const outcomes = await made.worker.run({ ...DATA, ruleIds: ['r1', 'r2'] });
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['duplicate', 'duplicate']);
    expect(made.steps.run).not.toHaveBeenCalled();
  });

  it('хозяин-папка: шаги идут с хостом-папкой, журнал пишет вид «node» (#448)', async () => {
    const made = makeWorker();
    const data: RuleJobData = { ...DATA, recordKind: 'node' };

    expect(await statuses(made.worker, data)).toEqual(['done']);

    // Условия и шаги правила считаются от папки: «эта запись» — папка, её
    // проект и вид — в записи хоста (ConditionHost.kind === 'node').
    expect(made.conditions.runtime).toHaveBeenCalledWith(
      expect.anything(),
      { kind: 'node', id: RECORD },
      { id: OWNER, permissions: [] },
      { trustHost: true },
    );
    expect(made.steps.run).toHaveBeenCalledWith(
      expect.anything(),
      rule().steps,
      expect.objectContaining({ host: { kind: 'node', id: RECORD } }),
    );
    expect(made.inserted[0]).toMatchObject({
      recordKind: 'node',
      recordId: RECORD,
      status: 'done',
    });
  });

  it('шаг кнопки цели (via.kind=step) с унаследованным chain >= RULE_LIMITS.chain останавливает цикл правил', async () => {
    const made = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'step', chain: RULE_LIMITS.chain } },
    });
    expect(await statuses(made.worker)).toEqual(['skipped']);
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.inserted[0]).toMatchObject({
      status: 'skipped',
      reason: { kind: 'chain' },
    });
  });

  it('W14-1: правило с ownerId не запускается на невидимом секретном проекте и без портов (fail-closed)', async () => {
    const hidden = makeWorker({ projectVisible: false });
    expect(await statuses(hidden.worker, { ...DATA, recordKind: 'project' })).toEqual(['skipped']);
    expect(hidden.conditions.runtime).not.toHaveBeenCalled();
    expect(hidden.steps.run).not.toHaveBeenCalled();
    expect(hidden.repo.incrementFailures).not.toHaveBeenCalled();

    const noPorts = makeWorker({ omitProjectPorts: true });
    expect(await statuses(noPorts.worker, { ...DATA, recordKind: 'node' })).toEqual(['skipped']);
    expect(noPorts.conditions.runtime).not.toHaveBeenCalled();
    expect(noPorts.steps.run).not.toHaveBeenCalled();

    // W15-1: read-only PROJECT_VIEW_SECRET не даёт мутировать чужой секретный проект.
    const supervisor = makeWorker({
      projectVisible: false,
      ownerPermissions: [Permission.PROJECT_SETUP_MANAGE, Permission.PROJECT_VIEW_SECRET],
    });
    expect(await statuses(supervisor.worker, { ...DATA, recordKind: 'project' })).toEqual([
      'skipped',
    ]);
    expect(supervisor.steps.run).not.toHaveBeenCalled();

    // W15-2: деактивированный владелец не может запускать правила проекта даже с WORKFLOW_MANAGE.
    const fired = makeWorker({
      ownerActive: false,
      ownerPermissions: [Permission.WORKFLOW_MANAGE],
    });
    expect(await statuses(fired.worker, { ...DATA, recordKind: 'project' })).toEqual(['skipped']);
    expect(fired.steps.run).not.toHaveBeenCalled();
  });
});
