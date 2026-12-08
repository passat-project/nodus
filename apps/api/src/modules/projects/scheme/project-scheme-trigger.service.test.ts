import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type ProjectSchemeDocument } from '@nodus/contracts';

import { ProjectSchemeMilestoneService } from './project-scheme-milestone.service.js';
import { ProjectSchemeTriggerService } from './project-scheme-trigger.service.js';

/**
 * Тесты триггеров «сама» и вех схемы проекта (#38 п.7–12, п.17, п.19):
 * - запуск по `completed` и пропуск отменённых;
 * - `joinMode: 'all'` vs `'each'`;
 * - дедуп через `workflow_rule_runs`;
 * - оценка вехи (ожидающие работы, скрытие чужих задач, `allInactive`, обход с причиной).
 */

const PROJ = '00000000-0000-4000-8000-000000000001';
const WF = '00000000-0000-4000-8000-000000000002';
const ST1 = '00000000-0000-4000-8000-000000000003';
const TR_MILE = '00000000-0000-4000-8000-000000000004';
const TASK_TYPE = '00000000-0000-4000-8000-000000000005';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';

function makeCard(id: string, opts: { joinMode?: 'all' | 'each'; enabled?: boolean } = {}) {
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
    joinMode: opts.joinMode ?? 'all',
    condition: null,
    enabled: opts.enabled ?? true,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
  };
}

function makeTask(id: string, cardId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Задача ${id}`,
    typeId: TASK_TYPE,
    nodeId: null,
    stageId: 'st-done',
    stageName: 'Завершена',
    stageSortOrder: 2,
    systemState: 'closed',
    outcome: 'success',
    assigneeId: MANAGER,
    customFields: {},
    originCardId: cardId,
    originStepId: 'start',
    originValueKey: 'project',
    ...overrides,
  };
}

function makeTriggerKit(
  scheme: ProjectSchemeDocument,
  tasks: ReturnType<typeof makeTask>[],
  opts: { recordOk?: boolean } = {},
) {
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
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const projects = { findById: vi.fn(async () => project) };
  const nodes = { listByProject: vi.fn(async () => []) };
  const engine = { createWorkForCardInTx: vi.fn(async () => 'new-task-id') };
  const milestones = { tryAutoApplyInTx: vi.fn(async () => ({ applied: false })) };
  const taskOrigins = { projectSchemeTasks: vi.fn(async () => tasks) };
  const workflowBridge = {
    recordSchemeRuleRun: vi.fn(async () => opts.recordOk ?? true),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const service = new ProjectSchemeTriggerService(
    txRunner as never,
    projects as never,
    nodes as never,
    engine as never,
    milestones as never,
    taskOrigins as never,
    workflowBridge as never,
    undefined,
    logger as never,
  );
  return { service, engine, milestones, workflowBridge, project };
}

describe('ProjectSchemeTriggerService & ProjectSchemeMilestoneService (#38)', () => {
  it('связь «сама» срабатывает при завершении работы, а отменённую задачу игнорирует', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1'), makeCard('c2')],
      edges: [
        {
          id: 'e1',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
          mode: 'auto',
          enabled: true,
        },
        {
          id: 'em',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR_MILE },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [{ transitionId: TR_MILE, autoApply: true }],
    };
    const doneKit = makeTriggerKit(scheme, [makeTask('t1', 'c1')]);
    await doneKit.service.onTaskEvent({ projectId: PROJ, taskId: 't1', kind: 'stage_changed' });
    expect(doneKit.engine.createWorkForCardInTx).toHaveBeenCalledTimes(1);
    expect(doneKit.milestones.tryAutoApplyInTx).toHaveBeenCalledTimes(1);

    // Отменённая задача не запускает исходящую связь.
    const cancelKit = makeTriggerKit(scheme, [makeTask('t2', 'c1', { outcome: 'cancelled' })]);
    await cancelKit.service.onTaskEvent({ projectId: PROJ, taskId: 't2', kind: 'stage_changed' });
    expect(cancelKit.engine.createWorkForCardInTx).not.toHaveBeenCalled();
  });

  it('joinMode: all ждёт завершения обеих входящих карточек и дедуплицирует повтор события', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1'), makeCard('c2'), makeCard('c3', { joinMode: 'all' })],
      edges: [
        {
          id: 'e1',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c3' },
          mode: 'auto',
          enabled: true,
        },
        {
          id: 'e2',
          source: { kind: 'card', cardId: 'c2', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c3' },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [],
    };
    // Выполнена только c1, c2 ещё в работе → c3 не создаётся.
    const partialKit = makeTriggerKit(scheme, [
      makeTask('t1', 'c1'),
      makeTask('t2', 'c2', { systemState: 'active', outcome: null }),
    ]);
    await partialKit.service.onTaskEvent({ projectId: PROJ, taskId: 't1', kind: 'stage_changed' });
    expect(partialKit.engine.createWorkForCardInTx).not.toHaveBeenCalled();

    // Обе выполнены, но recordSchemeRuleRun вернул false (дубль события) → задача не создаётся повторно.
    const dupKit = makeTriggerKit(scheme, [makeTask('t1', 'c1'), makeTask('t2', 'c2')], {
      recordOk: false,
    });
    await dupKit.service.onTaskEvent({ projectId: PROJ, taskId: 't2', kind: 'stage_changed' });
    expect(dupKit.engine.createWorkForCardInTx).not.toHaveBeenCalled();
  });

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

    // Чужой пользователь видит количество ожиданий, но не taskId/название чужой задачи.
    const actor: AuthUser = { id: OTHER, email: 'o@nodus.by', displayName: 'O', permissions: [] };
    const decorated = await svc.decorateTransitions({} as never, PROJ, actor, [
      { id: TR_MILE, blockedBy: [], canOverride: false } as never,
    ]);
    expect(decorated[0]!.blockedBy[0]).toMatchObject({
      kind: 'scheme_milestone',
      count: 1,
      hiddenCount: 1,
    });
    expect(decorated[0]!.milestoneWaiting?.[0]).toMatchObject({
      taskId: null,
      title: '—',
      stageName: '—',
    });

    // Без override → 409; с override без причины → 422; от РП с причиной → ok.
    const managerUser: AuthUser = {
      id: MANAGER,
      email: 'm@nodus.by',
      displayName: 'M',
      permissions: [],
    };
    await expect(
      svc.assertCanExecuteTransition({} as never, project as never, TR_MILE, managerUser, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED, httpStatus: 409 });

    await expect(
      svc.assertCanExecuteTransition({} as never, project as never, TR_MILE, managerUser, {
        override: true,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_OVERRIDE_REASON_REQUIRED, httpStatus: 422 });

    await expect(
      svc.assertCanExecuteTransition({} as never, project as never, TR_MILE, managerUser, {
        override: true,
        reason: 'Согласовано директором',
      }),
    ).resolves.toBe(true);
  });

  it('tryAutoApplyInTx вызывает engine.execute в режиме automation без PROJECT_MANAGE', async () => {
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
    const execute = vi.fn();
    const svc = new ProjectSchemeMilestoneService(
      { findById: vi.fn(async () => project) } as never,
      { listByProject: vi.fn(async () => []) } as never,
      {
        projectSchemeTasks: vi.fn(async () => [
          {
            id: 't-done',
            typeId: TASK_TYPE,
            nodeId: null,
            originCardId: 'c1',
            stageId: 's-done',
            stageName: 'Готово',
            stageSortOrder: 2,
            systemState: 'closed',
            outcome: 'done',
            title: 'Готовая',
            customFields: {},
          },
        ]),
      } as never,
      { visibleForMany: vi.fn(async () => new Set<string>()) } as never,
      {
        available: vi.fn(async () => [{ id: TR_MILE, name: 'В экспертизу', blockedBy: [] }]),
        execute,
      } as never,
    );

    const res = await svc.tryAutoApplyInTx({} as never, PROJ);
    expect(res).toEqual({ applied: true, transitionId: TR_MILE });
    expect(execute).toHaveBeenCalledWith(
      expect.anything(),
      PROJ,
      'project',
      expect.objectContaining({ permissions: [] }),
      { transitionId: TR_MILE },
      { automation: { depth: 1, runSteps: true } },
    );
  });
});
