import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, RULE_LIMITS, type WorkflowRule } from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { WorkflowRulesWorker } from '../rules/workflow-rules.worker.js';
import {
  canOwnerRunOnProjectHost,
  isTransientRuleError,
  safeDisabledOwnerId,
} from '../rules/workflow-rules.worker.helpers.js';
import { collectWorkflowRegistryRefs } from './editor/workflow-registry-refs.js';
import { runLinkRecordsStep } from './steps/step-runner.mutations.js';
import { formulaFieldIds } from './steps/step-runner.registries-helpers.js';
import { StepRunner } from './steps/step-runner.service.js';

const TX = {} as TransactionClient;
const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const T1 = '00000000-0000-4000-8000-000000000021';
const U1 = '00000000-0000-4000-8000-000000000031';
const F1 = '00000000-0000-4000-8000-000000000041';
const P1 = '00000000-0000-4000-8000-000000000051';
const REG1 = '00000000-0000-4000-8000-000000000061';

/** Регрессионные тесты Волны 7A: правила и шаги автоматизации (W6-02, W6-11..W6-15). */
describe('Волна 7A: правила и шаги автоматизации (W6-02, W6-11..W6-15)', () => {
  it('W6-02: AutomationContext.runWithEventVia и WorkflowRulesWorker останавливают цикл формул', async () => {
    const expectedVia = {
      kind: 'rule' as const,
      ruleId: T1,
      ruleName: 'R1',
      sourceKind: 'task' as const,
      sourceId: S2,
      cascade: false,
      chain: 2,
    };
    let inside: unknown;
    await AutomationContext.runWithEventVia({ via: expectedVia }, async () => {
      inside = AutomationContext.current();
    });
    expect(inside).toEqual(expectedVia);

    const runWith = async (payload: Record<string, unknown>, onAutomation: boolean) => {
      const inserted: Record<string, unknown>[] = [];
      const rule: WorkflowRule = {
        id: T1,
        name: 'Цикл',
        enabled: true,
        ownerId: null,
        event: { kind: 'field_changed', field: `cf.${F1}` },
        conditions: [],
        steps: [],
        onAutomation,
      };
      const worker = new WorkflowRulesWorker(
        {
          findRun: vi.fn(async () => null),
          eventPayload: vi.fn(async () => payload),
          publishedRules: vi.fn(async () => [rule]),
          stateOf: vi.fn(async () => null),
          insertRun: vi.fn(async (_tx: unknown, r: Record<string, unknown>) => inserted.push(r)),
          resetState: vi.fn(),
          incrementFailures: vi.fn(async () => 1),
          disable: vi.fn(),
        } as never,
        { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
        { runtime: vi.fn() } as never,
        { run: vi.fn(async () => []) } as never,
        { execute: vi.fn(), lock: vi.fn() } as never,
        { emit: vi.fn() } as never,
        { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      );
      await worker.run({
        workflowId: S1,
        recordKind: 'task',
        recordId: S2,
        eventId: S3,
        ruleIds: [T1],
      });
      return inserted[0]?.reason;
    };

    expect(await runWith({ formulaWrite: true }, false)).toEqual({ kind: 'automation' });
    expect(await runWith({ automatic: true }, false)).toEqual({ kind: 'automation' });
    expect(
      await runWith(
        { formulaWrite: true, via: { ...expectedVia, chain: RULE_LIMITS.chain } },
        true,
      ),
    ).toEqual({ kind: 'chain' });
  });

  it('W6-11..W6-15: доверенные формулы, доступ владельца, retry на 40P01, порядок link и бюджет StepRunner', async () => {
    expect(
      formulaFieldIds([
        { field: `cf.${F1}`, value: { kind: 'formula', formula: { kind: 'literal', value: P1 } } },
        { field: `cf.${S1}`, value: { kind: 'self_ref' } },
      ]),
    ).toEqual([S1]);
    expect(
      collectWorkflowRegistryRefs({
        transitions: [
          {
            id: T1,
            rules: {
              conditions: [],
              validators: [],
              steps: [
                {
                  kind: 'add_registry_row',
                  id: 's1',
                  condition: null,
                  registryId: REG1,
                  writes: [{ field: `cf.${F1}`, value: { kind: 'value', value: S3 } }],
                },
              ],
            },
          },
        ],
      }).refFieldIds.has(F1),
    ).toBe(true);

    const deps = {
      profiles: { filterActiveUserIds: vi.fn(async () => [] as string[]) },
      roles: { effectivePermissions: vi.fn(async () => [] as string[]) },
      tasks: { visibleFor: vi.fn(async () => true) },
      letters: { visibleFor: vi.fn(async () => true) },
      registries: {
        rowVisibleFor: vi.fn(async () => false),
        canViewRegistry: vi.fn(async () => true),
      },
    };
    expect(
      await canOwnerRunOnProjectHost({ recordKind: 'task', recordId: S1 }, U1, {}, deps as never),
    ).toBe(false);
    expect(
      await safeDisabledOwnerId(
        { recordKind: 'registry_row', recordId: S1 },
        U1,
        { registryId: REG1 },
        deps as never,
      ),
    ).toBeNull();
    deps.profiles.filterActiveUserIds.mockResolvedValueOnce([U1]);
    expect(
      await canOwnerRunOnProjectHost(
        { recordKind: 'registry_row', recordId: S1 },
        U1,
        { registryId: REG1 },
        deps as never,
      ),
    ).toBe(false);

    expect(isTransientRuleError({ code: '40P01' })).toBe(true);
    expect(isTransientRuleError({ code: 'P2028' })).toBe(true);
    const incrementFailures = vi.fn();
    const worker = new WorkflowRulesWorker(
      {
        findRun: vi.fn(async () => null),
        eventPayload: vi.fn(async () => ({})),
        publishedRules: vi.fn(async () => [
          {
            id: T1,
            name: 'R',
            enabled: true,
            ownerId: null,
            event: { kind: 'record_created' },
            conditions: [],
            steps: [],
            onAutomation: false,
          },
        ]),
        stateOf: vi.fn(async () => null),
        insertRun: vi.fn(),
        incrementFailures,
        disable: vi.fn(),
      } as never,
      {
        runRetryable: vi.fn(async () => {
          throw Object.assign(new Error('deadlock'), { code: '40P01' });
        }),
        run: vi.fn(),
      } as never,
      { runtime: vi.fn() } as never,
      { run: vi.fn() } as never,
      { execute: vi.fn(), lock: vi.fn() } as never,
      { emit: vi.fn() } as never,
      { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    await expect(
      worker.run({ workflowId: S1, recordKind: 'task', recordId: S2, eventId: S3, ruleIds: [T1] }),
    ).rejects.toMatchObject({ code: '40P01' });
    expect(incrementFailures).not.toHaveBeenCalled();

    const order: string[] = [];
    await runLinkRecordsStep(
      {
        select: vi.fn(async () => [
          { kind: 'task', id: S3, name: '3' },
          { kind: 'task', id: S1, name: '1' },
        ]),
        consumeOps: vi.fn(),
        failure: vi.fn(),
      } as never,
      {
        find: () => ({
          link: vi.fn(async (_tx: unknown, _from: string, to: string) => order.push(to)),
        }),
      } as never,
      TX,
      {
        kind: 'link_records',
        id: 'l1',
        condition: null,
        target: { subject: { kind: 'subtasks' }, where: [] },
        relation: 'relates',
        direction: 'out',
      },
      '1',
      {
        host: { kind: 'task', id: S2 },
        actor: { id: U1, permissions: [] },
        owner: { kind: 'rule', id: T1, name: 'R' },
        depth: 0,
        transition: vi.fn(),
      },
      {} as never,
    );
    expect(order).toEqual([S1, S3]);

    const defsCall = vi.fn(async () => [{ id: F1, number: 1, type: 'text', name: 'Поле' }]);
    const runtime = {
      conditionPasses: vi.fn(async () => true),
      matching: vi.fn(async () => ({
        overflowed: false,
        records: [
          { kind: 'task', id: S1, name: 'T1' },
          { kind: 'task', id: S2, name: 'T2' },
        ],
      })),
    };
    const runner = new StepRunner(
      { runtime: vi.fn(async () => runtime) } as never,
      { find: () => ({ writeFields: vi.fn(async () => undefined) }) } as never,
      { emit: vi.fn() } as never,
      {} as never,
      { definitions: defsCall } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await runner.run(
      TX,
      [
        {
          kind: 'for_each',
          id: 'fe1',
          condition: null,
          target: { subject: { kind: 'subtasks' }, where: [] },
          steps: [
            {
              kind: 'set_fields',
              id: 'sf1',
              condition: null,
              target: { subject: { kind: 'self' }, where: [] },
              writes: [{ field: `cf.${F1}`, value: { kind: 'value', value: 'ok' } }],
            },
          ],
        },
      ],
      {
        host: { kind: 'task', id: S3 },
        actor: { id: U1, permissions: [] },
        owner: { kind: 'rule', id: T1, name: 'R' },
        depth: 0,
        transition: vi.fn(),
      },
    );
    expect(defsCall).toHaveBeenCalledTimes(1);
    await expect(
      runner.run(
        TX,
        [
          {
            kind: 'set_fields',
            id: 'sf2',
            condition: null,
            target: { subject: { kind: 'subtasks' }, where: [] },
            writes: [{ field: `cf.${F1}`, value: { kind: 'value', value: 'ok' } }],
          },
        ],
        {
          host: { kind: 'task', id: S3 },
          actor: { id: U1, permissions: [] },
          owner: { kind: 'rule', id: T1, name: 'R' },
          depth: 0,
          budget: { opsRemaining: 1 },
          transition: vi.fn(),
        },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_STEP_FAILED,
      details: expect.objectContaining({ reason: 'too_many_records' }),
    });
  });
});
