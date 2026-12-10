import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GATE_OVERRIDE,
  ErrorCode,
  Permission,
  type WorkflowDocument,
  type WorkflowRule,
} from '@nodus/contracts';

import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import {
  assertProjectInstanceWorkflowSafe,
  changedOrNewRulesForAccessCheck,
  mergePreservedOverrides,
  parseStoredWorkflowRules,
} from './project-workflow-instance-guard.helpers.js';
import { saveProjectInstanceWorkflowWithAccess } from './project-workflow-instance.helpers.js';

/** Генератор валидных UUID и базовых структур для guard-тестов. */
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const [P1, WF1, S1, S2, TR1, U1, U2, R1, R2] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const crud = () => ({ update: vi.fn(), create: vi.fn() });

const STEP = {
  kind: 'notify' as const,
  condition: null,
  recipients: [{ kind: 'users' as const, userIds: [U1] }],
  text: { kind: 'text' as const, text: 'Ок' },
};
const FORM = { enabled: false, sections: [], locks: [], windowWidth: 'normal' as const };
const COND = [{ kind: 'role_in' as const, roles: ['manager' as const] }];
const FV = {
  kind: 'formula' as const,
  formula: { kind: 'literal' as const, value: true },
  title: 'П',
  override: { mode: 'forbidden' as const, extraUserIds: [U1] },
};
const FOREIGN_RULE = parseStoredWorkflowRules([
  {
    id: R1,
    name: 'Чужое',
    enabled: true,
    ownerId: U2,
    event: { kind: 'record_created' },
    conditions: [],
    steps: [STEP],
    onAutomation: false,
  },
])[0]!;

/** Создаёт стадию маршрута. */
const st = (id: string, name: string, sortOrder: number, isInitial = false, closed = false) => ({
  id,
  code: null,
  name,
  color: (closed ? 'success' : 'info') as 'success' | 'info',
  systemState: (closed ? 'closed' : 'active') as 'closed' | 'active',
  outcome: (closed ? 'success' : null) as 'success' | null,
  resultIssued: false,
  readOnlyFields: [] as string[],
  isInitial,
  sortOrder,
});

/** Собирает `(meta, loaded)` с двумя стадиями и одним переходом. */
function makeState(openPressIds: string[] = []) {
  const stages = [st(S1, 'Старт', 0, true), st(S2, 'Финал', 1, false, true)];
  const meta = {
    kind: 'project',
    ownerId: P1,
    version: 1,
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    publishedById: null,
    layout: { stages: {}, transitions: {} },
    creation: null,
    rules: [] as WorkflowRule[],
  };
  const loaded: LoadedWorkflow = {
    id: WF1,
    stages: stages.map((s) => ({ ...s, workflowId: WF1, archivedAt: null })),
    transitions: [
      {
        id: TR1,
        name: 'Закрыть',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: { conditions: COND, validators: [FV], steps: [] },
        form: FORM,
        press: null,
      },
    ],
    actions: [],
  };
  const tx = {
    pressRound: {
      findMany: vi.fn(async () => openPressIds.map((transitionId) => ({ transitionId }))),
    },
    workflowStage: crud(),
    workflowTransition: crud(),
    workflowAction: crud(),
    workflow: { update: vi.fn() },
  };
  const workflows = {
    lockForUpdate: vi.fn(),
    findMeta: vi.fn(async () => meta),
    load: vi.fn(async () => loaded),
  };
  const doc: WorkflowDocument = {
    stages,
    transitions: loaded.transitions.map((t) => ({ ...t, code: null, form: FORM })),
    actions: [],
    rules: [],
    layout: { stages: {}, transitions: {} },
  };
  return { meta, loaded, tx, workflows, doc };
}

describe('project-workflow-instance-guard & withAccess (#38)', () => {
  it('changedOrNewRulesForAccessCheck и mergePreservedOverrides фильтруют правила и восстанавливают override', () => {
    const { loaded } = makeState();
    const own: WorkflowRule = {
      id: R2,
      name: 'Своё',
      enabled: true,
      ownerId: U1,
      event: { kind: 'record_created' },
      conditions: [],
      steps: [STEP],
      onAutomation: false,
    };
    expect(changedOrNewRulesForAccessCheck([FOREIGN_RULE], [FOREIGN_RULE, own], U1)).toEqual([own]);

    const merged = mergePreservedOverrides(
      loaded.transitions[0]!.rules,
      {
        conditions: [],
        validators: [
          { kind: 'result_present' },
          {
            kind: 'records',
            query: { subject: { kind: 'self' }, where: [], quantifier: 'any' },
            title: 'R',
            override: { mode: 'forbidden', extraUserIds: [U1] },
          },
        ],
        steps: [],
      },
      false,
    );
    expect(merged.validators[0]).toEqual({ kind: 'result_present' });
    expect((merged.validators[1] as { override: unknown }).override).toEqual(DEFAULT_GATE_OVERRIDE);
    expect(mergePreservedOverrides(loaded.transitions[0]!.rules, merged, true)).toBe(merged);
  });

  it('assertProjectInstanceWorkflowSafe защищает passed стадии и открытые раунды press', async () => {
    const { meta, loaded, tx, doc } = makeState([TR1]);
    await expect(
      assertProjectInstanceWorkflowSafe({
        tx: tx as never,
        meta,
        loaded,
        doc: { ...doc, stages: [st(S1, 'Изм', 0, true), st(S2, 'Финал', 1, false, true)] },
        opts: {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [S1, 'missing'],
          currentStageId: S2,
          canManageWorkflows: true,
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED });

    await expect(
      assertProjectInstanceWorkflowSafe({
        tx: tx as never,
        meta,
        loaded,
        doc: {
          ...doc,
          transitions: [
            {
              ...doc.transitions[0]!,
              rules: {
                ...doc.transitions[0]!.rules,
                conditions: [{ kind: 'role_in', roles: ['assistant'] }],
              },
            },
          ],
        },
        opts: {
          projectId: P1,
          baseVersion: 1,
          passedStageIds: [],
          currentStageId: S2,
          canManageWorkflows: true,
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
  });

  it('saveProjectInstanceWorkflowWithAccess учитывает WORKFLOW_MANAGE и пропускает неизменённые чужие правила', async () => {
    const { meta, tx, workflows, doc } = makeState();
    const customFields = { definitions: vi.fn(async () => []) };

    await saveProjectInstanceWorkflowWithAccess(
      { workflows: workflows as never, customFields: customFields as never },
      tx as never,
      WF1,
      doc,
      { id: U1, permissions: [Permission.WORKFLOW_MANAGE] } as never,
      { projectId: P1, baseVersion: 1, passedStageIds: [], currentStageId: S2 },
    );
    expect(customFields.definitions).toHaveBeenCalledTimes(1);

    const restricted = makeState();
    restricted.workflows.findMeta = vi.fn(async () => ({ ...meta, rules: [FOREIGN_RULE] }));
    await saveProjectInstanceWorkflowWithAccess(
      { workflows: restricted.workflows as never },
      restricted.tx as never,
      WF1,
      { ...doc, rules: [FOREIGN_RULE] },
      { id: U1, permissions: [] } as never,
      {
        projectId: P1,
        baseVersion: 1,
        passedStageIds: [],
        currentStageId: S2,
        canManageProject: true,
      },
    );
    expect(restricted.workflows.findMeta).toHaveBeenCalledWith(WF1, restricted.tx);
  });
});
