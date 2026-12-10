import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GATE_OVERRIDE,
  ErrorCode,
  type WorkflowDocument,
  type WorkflowRule,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { LoadedWorkflow } from '../workflow/workflow.repository.js';
import {
  passedStageIdsOfProject,
  readProjectInstanceWorkflow,
  saveProjectInstanceWorkflow,
} from './project-workflow-instance.helpers.js';

/** Генератор валидных UUID и базовых структур для тестов экземплярного маршрута. */
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const [P1, WF1, S1, S2, S3, TR1, TR2, ACT1, ACT2, U1, R1] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(
  id,
) as [string, string, string, string, string, string, string, string, string, string, string];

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
const nil = async () => null;
const NULL_WF = { lockForUpdate: vi.fn(), findMeta: vi.fn(nil), load: vi.fn(nil) };
const crud = () => ({ update: vi.fn(), create: vi.fn() });

/** Фабрика стадии маршрута. */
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

/** Фабрика перехода маршрута. */
const tr = (
  id: string,
  from: string | null,
  to: string,
  disp: 'primary' | 'button',
  ord: number,
  validators: (typeof FV)[] = [],
) => ({
  id,
  code: null,
  name: `П${ord}`,
  fromStageId: from,
  toStageId: to,
  display: disp,
  intent: 'action' as const,
  sortOrder: ord,
  rules: { conditions: COND, validators, steps: [] },
  form: FORM,
  press: null,
});

/** Фабрика действия маршрута. */
const act = (id: string, stageId: string | null, ord: number) => ({
  id,
  code: null,
  name: `Д${ord}`,
  stageId,
  display: 'button' as const,
  intent: 'service' as const,
  sortOrder: ord,
  rules: { conditions: COND, validators: [], steps: [STEP] },
  form: FORM,
});

/** Собирает метаданные, загруженный маршрут и моки транзакции/репозитория. */
function makeCtx(version = 1) {
  const meta = {
    kind: 'project',
    ownerId: P1,
    version,
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    publishedById: null,
    layout: { stages: { [S1]: { x: 1, y: 2 } }, transitions: {} },
    creation: null,
    rules: [] as WorkflowRule[],
  };
  const loaded: LoadedWorkflow = {
    id: WF1,
    stages: [st(S1, 'С1', 0, true), st(S2, 'С2', 1), st(S3, 'С3', 2, false, true)].map((s) => ({
      ...s,
      workflowId: WF1,
      archivedAt: null,
    })),
    transitions: [tr(TR1, S1, S2, 'primary', 0, [FV]), tr(TR2, S2, S3, 'button', 1)],
    actions: [act(ACT1, S2, 0), act(ACT2, null, 1)],
  };
  const tx = {
    pressRound: { findMany: vi.fn(async () => []) },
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
  return { meta, loaded, tx, workflows };
}

describe('project-workflow-instance.helpers (#38)', () => {
  it('readProjectInstanceWorkflow и passedStageIdsOfProject читают деталь и пройденные стадии', async () => {
    const { workflows } = makeCtx(3);
    expect(await readProjectInstanceWorkflow(NULL_WF as never, WF1, false)).toBeNull();
    const detail = await readProjectInstanceWorkflow(workflows as never, WF1, true);
    expect(detail?.version).toBe(3);
    expect(detail?.publishedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(
      (detail?.document.transitions[0]?.rules.validators[0] as { override?: unknown }).override,
    ).toEqual(DEFAULT_GATE_OVERRIDE);

    const tx = {
      transitionRecord: {
        findMany: vi.fn(async () => [
          { fromStageId: null },
          { fromStageId: S1 },
          { fromStageId: S1 },
          { fromStageId: S2 },
        ]),
      },
    };
    expect(await passedStageIdsOfProject(tx as never, P1, S2)).toEqual([S1]);
  });

  it('saveProjectInstanceWorkflow отклоняет missing meta, version conflict и invalid doc', async () => {
    const { tx, workflows } = makeCtx(2);
    const opts = {
      projectId: P1,
      baseVersion: 1,
      passedStageIds: [],
      currentStageId: S2,
      canManageWorkflows: true,
    };
    const emptyDoc: WorkflowDocument = {
      stages: [],
      transitions: [],
      actions: [],
      rules: [],
      layout: { stages: {}, transitions: {} },
    };

    await expect(
      saveProjectInstanceWorkflow(tx as never, NULL_WF as never, WF1, emptyDoc, opts),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      saveProjectInstanceWorkflow(tx as never, workflows as never, WF1, emptyDoc, opts),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_VERSION_CONFLICT });
    await expect(
      saveProjectInstanceWorkflow(tx as never, workflows as never, WF1, emptyDoc, {
        ...opts,
        baseVersion: 2,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_INVALID });
  });

  it('saveProjectInstanceWorkflow создаёт/обновляет/архивирует элементы и ремаппит id', async () => {
    const { tx, workflows } = makeCtx(1);
    const doc: WorkflowDocument = {
      stages: [st(S1, 'С1', 0, true), st(S2, 'С2', 1), st('new:s4', 'Финал', 2, false, true)],
      transitions: [
        tr(TR1, S1, S2, 'primary', 0, [FV]),
        tr('new:tr3', null, 'new:s4', 'button', 1),
      ],
      actions: [act(ACT1, S2, 0), act('new:act3', null, 1)],
      rules: [
        {
          id: R1,
          name: 'Пр',
          enabled: true,
          ownerId: U1,
          event: { kind: 'stage_reached', stageId: 'new:s4' },
          conditions: [],
          steps: [STEP],
          onAutomation: false,
        },
      ],
      layout: {
        stages: { 'new:s4': { x: 50, y: 60 }, ghost: { x: 0, y: 0 } },
        transitions: { 'new:tr3': { offset: 1 }, ghost: {} },
      },
    };

    const res = await saveProjectInstanceWorkflow(tx as never, workflows as never, WF1, doc, {
      projectId: P1,
      baseVersion: 1,
      passedStageIds: [S1],
      currentStageId: S2,
      canManageWorkflows: true,
      canManageProject: true,
      actorId: U1,
    });
    const newS4 = res.stageIdMap.get('new:s4')!;
    const newTr3 = res.transitionIdMap.get('new:tr3')!;
    expect(res.version).toBe(2);
    expect(newS4).not.toBe('new:s4');
    expect(tx.workflowStage.update.mock.calls.map((c) => c[0].where.id)).toEqual([S2, S3]);
    expect(tx.workflowStage.update.mock.calls[1]![0].data).toMatchObject({ isInitial: false });
    expect(tx.workflowTransition.create.mock.calls[0]![0].data).toMatchObject({
      id: newTr3,
      fromStageId: null,
      toStageId: newS4,
      press: Prisma.DbNull,
    });
    expect(tx.workflowTransition.update.mock.calls[1]![0].where.id).toBe(TR2);
    expect(tx.workflowAction.create.mock.calls[0]![0].data.stageId).toBeNull();
    expect(tx.workflowAction.update.mock.calls[1]![0].where.id).toBe(ACT2);
    expect(tx.workflow.update.mock.calls[0]![0].data).toMatchObject({
      version: 2,
      layout: { stages: { [newS4]: { x: 50, y: 60 } }, transitions: { [newTr3]: { offset: 1 } } },
    });
  });
});
