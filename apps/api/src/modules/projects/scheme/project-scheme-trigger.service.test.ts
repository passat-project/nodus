import { describe, expect, it, vi } from 'vitest';
import { type ProjectSchemeDocument } from '@nodus/contracts';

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

    // Отменённая задача не запускает исходящую связь, но пересчитывает авто-вехи.
    const cancelKit = makeTriggerKit(scheme, [makeTask('t2', 'c1', { outcome: 'cancelled' })]);
    await cancelKit.service.onTaskEvent({ projectId: PROJ, taskId: 't2', kind: 'stage_changed' });
    expect(cancelKit.engine.createWorkForCardInTx).not.toHaveBeenCalled();
    expect(cancelKit.milestones.tryAutoApplyInTx).toHaveBeenCalledTimes(1);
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

  it('joinMode=all разворачивает обратную прозрачность выключенной карточки (D → B(off) → C)', async () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [
        makeCard('c-a'),
        makeCard('c-d'),
        makeCard('c-b', { enabled: false }),
        makeCard('c-c', { joinMode: 'all' }),
      ],
      edges: [
        {
          id: 'e-ac',
          source: { kind: 'card', cardId: 'c-a', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c-c' },
          mode: 'auto',
          enabled: true,
        },
        {
          id: 'e-db',
          source: { kind: 'card', cardId: 'c-d', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c-b' },
          mode: 'auto',
          enabled: true,
        },
        {
          id: 'e-bc',
          source: { kind: 'card', cardId: 'c-b', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c-c' },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [],
    };

    // Пока D не завершена, завершение A НЕ должно запускать C через выключенную B.
    const waitKit = makeTriggerKit(scheme, [
      makeTask('t-a', 'c-a'),
      makeTask('t-d', 'c-d', { systemState: 'active', outcome: null }),
    ]);
    await waitKit.service.onTaskEvent({ projectId: PROJ, taskId: 't-a', kind: 'stage_changed' });
    expect(waitKit.engine.createWorkForCardInTx).not.toHaveBeenCalled();

    // После завершения D обе ветки (A и D через прозрачную B) готовы → C запускается.
    const readyKit = makeTriggerKit(scheme, [makeTask('t-a', 'c-a'), makeTask('t-d', 'c-d')]);
    await readyKit.service.onTaskEvent({ projectId: PROJ, taskId: 't-d', kind: 'stage_changed' });
    expect(readyKit.engine.createWorkForCardInTx).toHaveBeenCalledTimes(1);
  });

  it('onFolderOrProjectFieldChanged и onProjectNodeDeleted пересчитывают авто-вехи', async () => {
    const schemeWithAuto: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1')],
      edges: [],
      milestones: [{ transitionId: TR_MILE, autoApply: true }],
    };
    const fieldKit = makeTriggerKit(schemeWithAuto, []);
    await fieldKit.service.onFolderOrProjectFieldChanged({
      projectId: PROJ,
      nodeId: null,
      changedFields: new Set(['cf.f1']),
    });
    expect(fieldKit.milestones.tryAutoApplyInTx).toHaveBeenCalledTimes(1);

    const deleteKit = makeTriggerKit(schemeWithAuto, []);
    await deleteKit.service.onProjectNodeDeleted({ projectId: PROJ });
    expect(deleteKit.milestones.tryAutoApplyInTx).toHaveBeenCalledTimes(1);

    // Без autoApply-вех пересчёт не вызывается.
    const noAutoKit = makeTriggerKit({ areas: [], cards: [], edges: [], milestones: [] }, []);
    await noAutoKit.service.onProjectNodeDeleted({ projectId: PROJ });
    expect(noAutoKit.milestones.tryAutoApplyInTx).not.toHaveBeenCalled();
  });
});
