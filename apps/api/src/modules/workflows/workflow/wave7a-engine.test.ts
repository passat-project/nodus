import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { canShow, vacancyReasons } from './engine/transition-availability.js';
import { WorkflowEngine } from './engine/workflow-engine.js';
import { parseRules, passesConditions } from './transition-rules.js';

const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const T1 = '00000000-0000-4000-8000-000000000021';
const U1 = '00000000-0000-4000-8000-000000000031';
const P1 = '00000000-0000-4000-8000-000000000051';

/** Регрессионные тесты Волны 7A: движок переходов (W6-01, W6-04). */
describe('Волна 7A: движок переходов (W6-01, W6-04)', () => {
  const recCond = {
    kind: 'records' as const,
    query: { subject: { kind: 'self' as const }, where: [], quantifier: 'all' as const },
  };
  const formCond = {
    kind: 'formula' as const,
    formula: { kind: 'literal' as const, value: true },
  };
  const roleCond = { kind: 'role_in' as const, roles: ['manager' as const] };
  const makeSubj = (roles: string[], actsWithoutConditions = false) => ({
    roles: new Set(roles),
    permissions: [] as string[],
    bypassConditions: false,
    actsWithoutConditions,
    canOverrideGates: true,
    vacantDeciderTransitionIds: new Set([T1]),
  });

  it('W6-01: разделение actorConditions и dataConditions, И для данных и vacancyReasons', () => {
    const rules = parseRules({ conditions: [roleCond, recCond] });
    expect(passesConditions(rules, makeSubj(['manager']), () => false)).toBe(false);
    expect(passesConditions(rules, makeSubj(['observer']), () => true)).toBe(false);
    expect(passesConditions(rules, makeSubj(['manager']), () => true)).toBe(true);

    const multiData = parseRules({ conditions: [roleCond, recCond, formCond] });
    expect(passesConditions(multiData, makeSubj(['manager']), (c) => c.kind === 'records')).toBe(
      false,
    );

    const onlyData = parseRules({ conditions: [recCond] });
    expect(passesConditions(onlyData, makeSubj(['observer'], false), () => true)).toBe(false);
    expect(passesConditions(onlyData, makeSubj(['creator'], true), () => true)).toBe(true);

    const t = { id: T1, rules };
    expect(canShow(t, makeSubj(['observer']), () => false)).toBe(false);
    expect(canShow(t, makeSubj(['observer']), () => true)).toBe(true);
    expect(vacancyReasons(t, makeSubj(['observer']))).toEqual([{ kind: 'decider_vacant' }]);
    expect(vacancyReasons(t, makeSubj(['manager']))).toEqual([]);
  });

  it('W6-04: смена projectId в окне перехода не повышает права обхода гейтов', async () => {
    const subject0 = {
      workflowId: S1,
      stageId: S1,
      typeId: S2,
      roles: new Set(['creator']),
      permissions: [],
      bypassConditions: false,
      actsWithoutConditions: true,
      canOverrideGates: false,
      projectRoles: new Set<string>(),
      facts: {
        description: '',
        deadline: null,
        assigneeId: null,
        plannedMinutes: null,
        checklistDone: 0,
        checklistTotal: 0,
        openSubtasks: 1,
        reviewSubtasks: 0,
        spentMinutes: 0,
        hasResult: false,
        resultFiles: 0,
        customFields: {},
        activeCustomFieldIds: new Set<string>(),
        inTypeCustomFieldIds: new Set<string>(),
        creatorId: U1,
        stageId: S1,
        systemState: 'active',
      },
    };
    const adapter = {
      lock: vi.fn(async () => undefined),
      subject: vi
        .fn()
        .mockResolvedValueOnce(subject0)
        .mockResolvedValueOnce({ ...subject0, projectRoles: new Set(['manager']) }),
      applyForm: vi.fn(async () => ({
        fields: { projectId: { from: null, to: P1 } },
        timeEntryId: null,
        result: null,
      })),
      applyStage: vi.fn(async () => undefined),
    };
    const workflow = {
      id: S1,
      stages: [
        {
          id: S1,
          code: 'a',
          name: 'A',
          color: 'info',
          systemState: 'active',
          outcome: null,
          isInitial: true,
          sortOrder: 0,
          workflowId: S1,
          archivedAt: null,
          resultIssued: false,
        },
        {
          id: S2,
          code: 'b',
          name: 'B',
          color: 'success',
          systemState: 'closed',
          outcome: 'success',
          isInitial: false,
          sortOrder: 1,
          workflowId: S1,
          archivedAt: null,
          resultIssued: false,
        },
      ],
      transitions: [
        {
          id: T1,
          name: 'Закрыть',
          fromStageId: S1,
          toStageId: S2,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          rules: parseRules({
            conditions: [{ kind: 'role_in', roles: ['creator'] }],
            validators: [
              {
                kind: 'records',
                title: 'Проверка',
                query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
                override: { mode: 'default', extraUserIds: [] },
              },
            ],
          }),
          form: {
            enabled: true,
            sections: [{ kind: 'fields' as const, fields: ['project' as const] }],
          },
          press: null,
        },
      ],
      actions: [],
    };
    const engine = new WorkflowEngine(
      { load: vi.fn(async () => workflow), lockForShare: vi.fn(async () => undefined) } as never,
      { get: () => adapter } as never,
      { insert: vi.fn() } as never,
      {} as never,
      {
        runtime: vi.fn(async () => ({
          conditionPasses: vi.fn(async () => true),
          validatorReason: vi.fn(async () => ({ kind: 'records', title: 'Проверка' })),
        })),
      } as never,
      { plan: vi.fn(async () => ({ ok: true, issue: vi.fn(async () => ({})) })) } as never,
      { run: vi.fn(async () => []) } as never,
    );
    await expect(
      engine.execute(
        {} as never,
        S3,
        'letter',
        { id: U1, permissions: [] },
        { transitionId: T1 },
        { override: true, reason: 'Причина', form: { fields: { projectId: P1 } } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
