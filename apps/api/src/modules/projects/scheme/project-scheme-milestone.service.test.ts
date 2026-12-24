import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type ProjectSchemeDocument } from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ProjectSchemeMilestoneService } from './project-scheme-milestone.service.js';

/**
 * Тесты сервиса вех схемы проекта (#38 п.12, п.17):
 * - оценка ожидающих работ, скрытие чужих задач, обход с причиной;
 * - автопереход вехи без фильтрации `canShow`, дедуп и безопасный перехват `DomainException`.
 */

const PROJ = '00000000-0000-4000-8000-000000000001';
const WF = '00000000-0000-4000-8000-000000000002';
const ST1 = '00000000-0000-4000-8000-000000000003';
const TR_MILE = '00000000-0000-4000-8000-000000000004';
const TASK_TYPE = '00000000-0000-4000-8000-000000000005';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';

function makeCard(id: string) {
  return {
    id,
    areaId: null,
    typeId: TASK_TYPE,
    name: `Card ${id}`,
    title: { kind: 'literal' as const, value: id },
    description: null,
    fields: [],
    deadline: { kind: 'none' as const },
    assignee: { kind: 'project_role' as const, role: 'manager' as const },
    createdBy: 'scheme' as const,
    quantity: { kind: 'single' as const },
    place: 'area_folder' as const,
    joinMode: 'all' as const,
    condition: null,
    enabled: true,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
  };
}

function makeTask(id: string, cardId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    number: 1,
    title: `Task ${id}`,
    typeId: TASK_TYPE,
    nodeId: null,
    stageId: 'st-done',
    stageName: 'Выполнена',
    stageSortOrder: 2,
    systemState: 'closed',
    outcome: 'success',
    assigneeId: MANAGER,
    customFields: {},
    originCardId: cardId,
    originStepId: 'start',
    originValueKey: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('ProjectSchemeMilestoneService (#38 п.12, п.17)', () => {
  it('веха: waitingAll + скрытие чужих задач + обход руководством с причиной', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [
        {
          id: 'em1',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR_MILE },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR_MILE, autoApply: true }],
    };
    const project = {
      id: PROJ,
      workflowId: WF,
      stageId: ST1,
      managerId: MANAGER,
      assistantIds: [],
      archivedAt: null,
      folderTreeJson: null,
      schemeJson: scheme,
      customFields: {},
    };
    const activeTask = makeTask('t1', 'c1', {
      systemState: 'active',
      outcome: null,
      stageName: 'В работе',
    });
    const svc = new ProjectSchemeMilestoneService(
      { findById: vi.fn(async () => project) } as never,
      { listByProject: vi.fn(async () => []) } as never,
      { projectSchemeTasks: vi.fn(async () => [activeTask]) } as never,
      { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
      {} as never,
      undefined,
    );

    const evalRes = await svc.evaluateMilestone({} as never, project as never, TR_MILE);
    expect(evalRes?.ready).toBe(false);
    expect(evalRes?.waitingAll).toHaveLength(1);

    const actor: AuthUser = { id: OTHER, email: 'o@nodus.by', displayName: 'O', permissions: [] };
    const decorated = await svc.decorateTransitions({} as never, PROJ, actor, [
      { id: TR_MILE, blockedBy: [], canOverride: false } as never,
    ]);
    expect(decorated[0]!.blockedBy[0]).toMatchObject({
      kind: 'scheme_milestone',
      count: 1,
      hiddenCount: 1,
    });
    expect(decorated[0]!.milestoneWaiting).toEqual([]);

    // Оценка вехи возвращает 1 незавершённую работу (проверка обхода перенесена в WorkflowEngine.execute через адаптер).
    const freshEval = await svc.evaluateMilestone({} as never, project as never, TR_MILE);
    expect(freshEval?.ready).toBe(false);
    expect(freshEval?.waitingAll).toHaveLength(1);
  });

  it('tryAutoApplyInTx применяет веху без canShow, а при DomainException пишет skipped и не роняет tx', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [
        {
          id: 'em',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR_MILE },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR_MILE, autoApply: true }],
    };
    const project = {
      id: PROJ,
      workflowId: WF,
      stageId: ST1,
      managerId: MANAGER,
      assistantIds: [],
      archivedAt: null,
      customFields: {},
      schemeJson: scheme,
    };
    const wfBridge = {
      getProjectInstanceWorkflow: vi.fn(async () => ({
        document: {
          transitions: [
            {
              id: TR_MILE,
              name: 'В экспертизу',
              fromStageId: ST1,
              toStageId: 'st-2',
              press: null,
              form: { enabled: false, sections: [] },
            },
          ],
        },
      })),
      hasSchemeRuleRun: vi.fn(async () => false),
      recordSchemeRuleRun: vi.fn(async () => true),
    };
    let capturedVia: ReturnType<typeof AutomationContext.current>;
    const execute = vi.fn(async () => {
      capturedVia = AutomationContext.current();
    });
    const svc = new ProjectSchemeMilestoneService(
      { findById: vi.fn(async () => project) } as never,
      { listByProject: vi.fn(async () => []) } as never,
      { projectSchemeTasks: vi.fn(async () => [makeTask('t-done', 'c1')]) } as never,
      { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
      { execute } as never,
      undefined,
      undefined,
      wfBridge as never,
    );

    const ok = await svc.tryAutoApplyInTx({} as never, PROJ);
    expect(ok).toEqual({ applied: true, transitionId: TR_MILE });
    expect(capturedVia).toEqual({
      kind: 'rule',
      ruleId: TR_MILE,
      ruleName: 'В экспертизу',
      sourceKind: 'project',
      sourceId: PROJ,
      cascade: true,
      chain: 1,
    });
    expect(execute).toHaveBeenCalledWith(
      expect.anything(),
      PROJ,
      'project',
      expect.objectContaining({ permissions: [] }),
      { transitionId: TR_MILE },
      { automation: { depth: 1, runSteps: true, chain: 1 } },
    );

    // Ограничение глубины: при depth >= 4 автопереход вехи немедленно останавливается.
    const findById = vi.fn(async () => project);
    const deepSvc = new ProjectSchemeMilestoneService(
      { findById } as never,
      { listByProject: vi.fn(async () => []) } as never,
      { projectSchemeTasks: vi.fn(async () => [makeTask('t-done', 'c1')]) } as never,
      { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
      { execute } as never,
      undefined,
      undefined,
      wfBridge as never,
    );
    await expect(deepSvc.tryAutoApplyInTx({} as never, PROJ, 4)).resolves.toEqual({
      applied: false,
    });
    expect(findById).not.toHaveBeenCalled();

    // Бизнес-отказ стороннего гейта не бросает исключение наружу, а пишет `skipped`.
    execute.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_TRANSITION_BLOCKED, 'Blocked by gate', {}, 409),
    );
    const blocked = await svc.tryAutoApplyInTx({} as never, PROJ);
    expect(blocked).toEqual({ applied: false });
    expect(wfBridge.recordSchemeRuleRun).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'skipped', reason: ErrorCode.WORKFLOW_TRANSITION_BLOCKED }),
    );
  });

  it('веха с триггером field_changed проверяет срабатывание именно по паре (edgeId, taskId)', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [
        {
          id: 'e-fc',
          mode: 'auto',
          source: {
            kind: 'card',
            cardId: 'c1',
            trigger: 'field_changed',
            fieldKey: 'cf.11111111-1111-4111-8111-111111111111',
          },
          target: { kind: 'project_transition', transitionId: TR_MILE },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR_MILE, autoApply: true }],
    };
    const project = {
      id: PROJ,
      workflowId: WF,
      stageId: ST1,
      managerId: MANAGER,
      assistantIds: [],
      archivedAt: null,
      folderTreeJson: null,
      schemeJson: scheme,
      customFields: {},
    };
    const task = makeTask('t-cur', 'c1', { systemState: 'active', outcome: null });
    const mkSvc = (keys: string[]) =>
      new ProjectSchemeMilestoneService(
        { findById: vi.fn(async () => project) } as never,
        { listByProject: vi.fn(async () => []) } as never,
        { projectSchemeTasks: vi.fn(async () => [task]) } as never,
        { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
        {} as never,
        undefined,
        undefined,
        { firedSchemeEdgeRecordKeys: vi.fn(async () => keys) } as never,
      );

    // Чужой taskId не засчитывается для t-cur; свой `e-fc:t-cur` делает веху ready.
    expect(
      (await mkSvc(['e-fc:t-other']).evaluateMilestone({} as never, project as never, TR_MILE))
        ?.ready,
    ).toBe(false);
    expect(
      (await mkSvc(['e-fc:t-cur']).evaluateMilestone({} as never, project as never, TR_MILE))
        ?.ready,
    ).toBe(true);
  });
});
