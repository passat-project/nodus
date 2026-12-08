import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, workflowRuleRunReasonSchema, type WorkflowDocument } from '@nodus/contracts';

import { saveProjectInstanceWorkflow } from './project-workflow-instance.helpers.js';
import { recordSchemeRuleRunInDb, schemeEventKeyToUuid } from './project-workflow-runs.helpers.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const WF1 = '22222222-2222-4222-8222-222222222222';
const S1 = '33333333-3333-4333-8333-333333333333';
const S2 = '44444444-4444-4444-8444-444444444444';
const TR1 = '55555555-5555-4555-8555-555555555555';

function stageOf(
  id: string,
  name: string,
  opts: { initial?: boolean; closed?: boolean; order: number },
) {
  return {
    id,
    code: null,
    name,
    color: (opts.closed ? 'success' : 'info') as 'success' | 'info',
    systemState: (opts.closed ? 'closed' : 'active') as 'closed' | 'active',
    outcome: (opts.closed ? 'success' : null) as 'success' | null,
    resultIssued: false,
    readOnlyFields: [] as string[],
    isInitial: Boolean(opts.initial),
    sortOrder: opts.order,
  };
}

function makeLoaded(overrides?: {
  ownerId?: string | null;
  version?: number;
  validators?: unknown[];
}) {
  const meta = {
    kind: 'project',
    ownerId: overrides?.ownerId === undefined ? P1 : overrides.ownerId,
    version: overrides?.version ?? 1,
    publishedAt: new Date(),
    publishedById: null,
    layout: {},
    creation: null,
    rules: [],
  };
  const loaded = {
    id: WF1,
    stages: [
      stageOf(S1, 'В работе', { initial: true, order: 0 }),
      stageOf(S2, 'Готов', { closed: true, order: 1 }),
    ],
    transitions: [
      {
        id: TR1,
        name: 'Завершить',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: { conditions: [], validators: overrides?.validators ?? [], steps: [] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
        press: null,
      },
    ],
    actions: [],
  };
  return { meta, loaded };
}

function makeDoc(overrides?: Partial<WorkflowDocument>): WorkflowDocument {
  return {
    stages: [
      stageOf(S1, 'В работе', { initial: true, order: 0 }),
      stageOf(S2, 'Готов', { closed: true, order: 1 }),
    ],
    transitions: [
      {
        id: TR1,
        code: null,
        name: 'Завершить',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: { conditions: [{ kind: 'role_in', roles: ['manager'] }], validators: [], steps: [] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
        press: null,
      },
    ],
    actions: [],
    rules: [],
    layout: { stages: {}, transitions: {} },
    ...overrides,
  };
}

/** Собирает мок репозитория маршрутов для unit-тестов. */
function mockWf(meta: unknown, loaded: unknown) {
  return {
    lockForUpdate: vi.fn(),
    findMeta: vi.fn(async () => meta),
    load: vi.fn(async () => loaded),
  };
}

describe('project-workflow-instance & runs helpers (#38)', () => {
  it('отклоняет 403 при попытке переписать общий маршрут типа (`ownerId === null`)', async () => {
    const { meta, loaded } = makeLoaded({ ownerId: null });
    await expect(
      saveProjectInstanceWorkflow({} as never, mockWf(meta, loaded) as never, WF1, makeDoc(), {
        projectId: P1,
        baseVersion: 1,
        passedStageIds: [],
        currentStageId: S1,
        canManageWorkflows: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('отклоняет 409 при попытке изменить systemState или readOnlyFields текущей стадии', async () => {
    const { meta, loaded } = makeLoaded();
    const tampered = makeDoc({
      stages: [{ ...makeDoc().stages[0]!, systemState: 'paused' }, makeDoc().stages[1]!],
    });
    await expect(
      saveProjectInstanceWorkflow({} as never, mockWf(meta, loaded) as never, WF1, tampered, {
        projectId: P1,
        baseVersion: 1,
        passedStageIds: [],
        currentStageId: S1,
        canManageWorkflows: true,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED });
  });

  it('отклоняет 403 при попытке удалить защищённый валидатор без workflow.manage', async () => {
    const { meta, loaded } = makeLoaded({
      validators: [{ kind: 'result_present', override: { mode: 'forbidden', extraUserIds: [] } }],
    });
    await expect(
      saveProjectInstanceWorkflow(
        { pressRound: { findMany: vi.fn(async () => []) } } as never,
        mockWf(meta, loaded) as never,
        WF1,
        makeDoc(),
        {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [],
          currentStageId: S1,
          canManageWorkflows: false,
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('recordSchemeRuleRunInDb пишет reason, строго валидный по workflowRuleRunReasonSchema', async () => {
    const createMany = vi.fn(async () => ({ count: 1 }));
    const ok = await recordSchemeRuleRunInDb({ workflowRuleRun: { createMany } } as never, {
      workflowId: WF1,
      ruleId: 'scheme:e1',
      ruleName: 'Тест',
      recordKind: 'task',
      recordId: S1,
      eventId: 'e1:t1:f1',
      status: 'skipped',
      reason: 'join_all_waiting',
    });
    expect(ok).toBe(true);
    const written = (createMany.mock.calls as unknown[][])[0]![0] as {
      data: [{ reason: unknown; eventId: string }];
    };
    expect(workflowRuleRunReasonSchema.safeParse(written.data[0].reason).success).toBe(true);
    expect(written.data[0].eventId).toBe(schemeEventKeyToUuid('e1:t1:f1'));
  });

  it('отклоняет 403 при добавлении нового обходного перехода в защищённую стадию без workflow.manage', async () => {
    const S3 = '99999999-9999-4999-8999-999999999999';
    const validator = {
      kind: 'formula',
      formula: { kind: 'literal', value: true },
      title: 'Проверка',
      override: { mode: 'forbidden', extraUserIds: [] },
    };
    const { meta, loaded } = makeLoaded({ validators: [validator] });
    const base = makeDoc();
    const withBypass = makeDoc({
      stages: [...base.stages, stageOf(`new:${S3}`, 'Промежуточная', { order: 2 })],
      transitions: [
        {
          ...base.transitions[0]!,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['manager'] }],
            validators: [validator as never],
            steps: [],
          },
        },
        {
          ...base.transitions[0]!,
          id: 'new:to-s3',
          name: 'В промежуточную',
          fromStageId: S1,
          toStageId: `new:${S3}`,
          display: 'button',
          sortOrder: 1,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['manager'] }],
            validators: [],
            steps: [],
          },
        },
        {
          ...base.transitions[0]!,
          id: 'new:bypass',
          name: 'Обход',
          fromStageId: `new:${S3}`,
          toStageId: S2,
          display: 'primary',
          sortOrder: 0,
          rules: {
            conditions: [{ kind: 'role_in', roles: ['manager'] }],
            validators: [],
            steps: [],
          },
        },
      ],
    });
    await expect(
      saveProjectInstanceWorkflow(
        { pressRound: { findMany: vi.fn(async () => []) } } as never,
        mockWf(meta, loaded) as never,
        WF1,
        withBypass,
        {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [],
          currentStageId: S1,
          canManageWorkflows: false,
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('отклоняет 403 при попытке удалить чужое/системное правило из doc.rules без workflow.manage', async () => {
    const { meta, loaded } = makeLoaded();
    meta.rules = [
      {
        id: '66666666-6666-4666-8666-666666666666',
        name: 'Системное правило',
        enabled: true,
        ownerId: null,
        event: { kind: 'stage_reached', stageId: S2 },
        conditions: [],
        steps: [],
      } as never,
    ];
    await expect(
      saveProjectInstanceWorkflow(
        { pressRound: { findMany: vi.fn(async () => []) } } as never,
        mockWf(meta, loaded) as never,
        WF1,
        makeDoc({ rules: [] }),
        {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [],
          currentStageId: S1,
          canManageWorkflows: false,
          actorId: '77777777-7777-4777-8777-777777777777',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('отклоняет 403 при добавлении второго условия (ИЛИ) или новой закрывающей стадии без workflow.manage', async () => {
    const { meta, loaded } = makeLoaded();
    loaded.transitions[0]!.rules = {
      conditions: [{ kind: 'permission', permission: 'project.manage' }] as never,
      validators: [],
      steps: [],
    };
    const weakened = makeDoc();
    weakened.transitions[0]!.rules.conditions = [
      { kind: 'permission', permission: 'project.manage' } as never,
      { kind: 'role_in', roles: ['manager'] },
    ];
    await expect(
      saveProjectInstanceWorkflow(
        { pressRound: { findMany: vi.fn(async () => []) } } as never,
        mockWf(meta, loaded) as never,
        WF1,
        weakened,
        {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [],
          currentStageId: S1,
          canManageWorkflows: false,
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
