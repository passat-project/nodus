import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, RULE_LIMITS, WORKFLOW_EVENTS, type WorkflowRule } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { WorkflowRulesWorker } from './workflow-rules.worker.js';
import type { RuleJobData } from './workflow-rules.queue.js';
import { RuleRunDuplicateError } from './workflow-rules.repository.js';

/** Юнит-сценарии воркера правил (#448): дедуп запуска, пропуски (выключено,
 *  автоматика, цепочка правил, условие), успех, сбой и автоотключение после
 *  серии сбоев. Воркер берёт шаги и условия из общего исполнителя — здесь он
 *  подменён, чтобы проверять только порядок решений и записи журнала. */

const WORKFLOW = '00000000-0000-4000-8000-0000000000f1';
const RECORD = '00000000-0000-4000-8000-0000000000a1';
const EVENT = '00000000-0000-4000-8000-0000000000e1';
const OWNER = '00000000-0000-4000-8000-0000000000b1';

const DATA: RuleJobData = {
  workflowId: WORKFLOW,
  ruleId: 'r1',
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
  opts: { rule?: WorkflowRule | undefined; payload?: Record<string, unknown> } = {},
) {
  const inserted: Record<string, unknown>[] = [];
  const repo = {
    findRun: vi.fn(async () => null),
    eventPayload: vi.fn(async () => opts.payload ?? {}),
    publishedRules: vi.fn(async () => [opts.rule ?? rule()]),
    stateOf: vi.fn(async () => null),
    insertRun: vi.fn(async (_tx: unknown, run: Record<string, unknown>) => {
      inserted.push(run);
    }),
    resetState: vi.fn(async () => undefined),
    incrementFailures: vi.fn(async () => 1),
    disable: vi.fn(async () => undefined),
  };
  const steps = {
    run: vi.fn(async () => [{ step: '1', kind: 'post_message', skipped: false, records: [] }]),
  };
  const conditions = { runtime: vi.fn(async () => ({ conditionPasses: vi.fn(async () => true) })) };
  const events = { emit: vi.fn(async () => undefined) };
  const worker = new WorkflowRulesWorker(
    repo as never,
    { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    conditions as never,
    steps as never,
    { execute: vi.fn() } as never,
    events as never,
    { setContext: vi.fn(), warn: vi.fn() } as never,
  );
  return { worker, repo, steps, conditions, events, inserted };
}

describe('WorkflowRulesWorker (#448)', () => {
  it('повтор задания при существующем запуске — выход без действий', async () => {
    const made = makeWorker();
    made.repo.findRun.mockResolvedValueOnce({ id: 'run-1' } as never);
    expect(await made.worker.run(DATA)).toBe('duplicate');
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.repo.insertRun).not.toHaveBeenCalled();
  });

  it('правило выключено в документе — пропуск «disabled»', async () => {
    const made = makeWorker({ rule: rule({ enabled: false }) });
    expect(await made.worker.run(DATA)).toBe('skipped');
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
    expect(await made.worker.run(DATA)).toBe('skipped');
    expect(made.inserted[0]).toMatchObject({ reason: { kind: 'disabled' } });
  });

  it('изменение от кнопки или правила при onAutomation=false — пропуск «automation»', async () => {
    const made = makeWorker({ payload: { via: { kind: 'rule', ruleId: 'r2' } } });
    expect(await made.worker.run(DATA)).toBe('skipped');
    expect(made.inserted[0]).toMatchObject({ reason: { kind: 'automation' } });
  });

  it('изменение от автоматики при onAutomation=true — выполняется', async () => {
    const made = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'step' } },
    });
    expect(await made.worker.run(DATA)).toBe('done');
    expect(made.steps.run).toHaveBeenCalledOnce();
  });

  it('цепочка правил длиннее RULE_LIMITS.chain — пропуск «chain», шаги не выполняются', async () => {
    const made = makeWorker({
      rule: rule({ onAutomation: true }),
      payload: { via: { kind: 'rule', ruleId: 'r2', chain: RULE_LIMITS.chain } },
    });
    expect(await made.worker.run(DATA)).toBe('skipped');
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
    expect(await chained.worker.run(DATA)).toBe('done');
    expect(chained.steps.run).toHaveBeenCalledWith(
      {},
      rule().steps,
      expect.objectContaining({ chain: 3 }),
    );

    const human = makeWorker();
    expect(await human.worker.run(DATA)).toBe('done');
    expect(human.steps.run).toHaveBeenCalledWith(
      {},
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
    expect(await made.worker.run(DATA)).toBe('skipped');
    expect(made.steps.run).not.toHaveBeenCalled();
    expect(made.inserted[0]).toMatchObject({
      status: 'skipped',
      reason: { kind: 'condition', index: 0 },
    });
  });

  it('успех: журнал «done» с отчётом шагов и сброс серии сбоев', async () => {
    const made = makeWorker();
    expect(await made.worker.run(DATA)).toBe('done');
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
    expect(made.repo.resetState).toHaveBeenCalledWith({}, WORKFLOW, 'r1');
  });

  it('ошибка шага: журнал «failed» с деталями отказа, счётчик сбоев +1', async () => {
    const made = makeWorker();
    const details = { step: '1', stepKind: 'post_message', reason: 'record_unsupported' };
    made.steps.run.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, 'Step 1 failed', details),
    );
    expect(await made.worker.run(DATA)).toBe('failed');
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'step', details },
    });
    expect(made.repo.incrementFailures).toHaveBeenCalledWith({}, WORKFLOW, 'r1');
    expect(made.repo.disable).not.toHaveBeenCalled();
    expect(made.events.emit).not.toHaveBeenCalled();
  });

  it('пятый сбой подряд — автоотключение и событие workflow.rule_disabled', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(new Error('boom'));
    made.repo.incrementFailures.mockResolvedValueOnce(5);
    expect(await made.worker.run(DATA)).toBe('failed');
    expect(made.inserted[0]).toMatchObject({
      status: 'failed',
      reason: { kind: 'error', message: 'boom' },
    });
    expect(made.repo.disable).toHaveBeenCalledWith({}, WORKFLOW, 'r1', expect.any(Date));
    expect(made.events.emit).toHaveBeenCalledWith(
      {},
      WORKFLOW_EVENTS.RULE_DISABLED,
      { workflowId: WORKFLOW, ruleId: 'r1', ruleName: 'Правило', ownerId: OWNER },
      expect.objectContaining({ aggregateType: 'workflow', aggregateId: WORKFLOW }),
    );
  });

  it('актор — владелец правила (прав нет); без владельца — системный актор', async () => {
    const owned = makeWorker();
    await owned.worker.run(DATA);
    expect(owned.conditions.runtime).toHaveBeenCalledWith(
      {},
      { kind: 'task', id: RECORD },
      { id: OWNER, permissions: [] },
    );
    const system = makeWorker({ rule: rule({ ownerId: null }) });
    await system.worker.run(DATA);
    expect(system.conditions.runtime).toHaveBeenCalledWith(
      {},
      { kind: 'task', id: RECORD },
      { id: '00000000-0000-0000-0000-000000000000', permissions: [] },
    );
  });

  it('гонка заданий: запуск уже записан — «дубль» без счёта сбоя и без второй строки', async () => {
    const made = makeWorker();
    made.repo.insertRun.mockRejectedValueOnce(new RuleRunDuplicateError());
    expect(await made.worker.run(DATA)).toBe('duplicate');
    // Транзакция шагов откатилась: сбоя нет, серия не сброшена, строка одна.
    expect(made.repo.incrementFailures).not.toHaveBeenCalled();
    expect(made.repo.resetState).not.toHaveBeenCalled();
    expect(made.inserted).toEqual([]);
  });

  it('сбой шага при уже записанном запуске — «дубль», а не сбой', async () => {
    const made = makeWorker();
    made.steps.run.mockRejectedValueOnce(new Error('boom'));
    made.repo.insertRun.mockRejectedValueOnce(new RuleRunDuplicateError());
    expect(await made.worker.run(DATA)).toBe('duplicate');
    expect(made.repo.incrementFailures).not.toHaveBeenCalled();
  });
});
