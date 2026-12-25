import type { ProjectRef } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TaskDtoMapper } from './task-dto.mapper.js';
import type { TaskListRow } from './task-row.js';

/** Создаёт минимальную строку задачи из БД для проверки маппинга списков. */
function makeRow(overrides: Partial<TaskListRow> = {}): TaskListRow {
  const now = new Date('2026-12-23T10:00:00.000Z');
  return {
    id: 't-1',
    number: 15,
    title: 'Задача закрытого проекта',
    typeId: 'type-1',
    stageId: 'stage-1',
    priority: 'normal',
    deadline: null,
    creatorId: 'u-1',
    assigneeId: 'u-2',
    participants: [],
    projectId: 'p-secret',
    nodeId: 'n-secret',
    parentId: 't-parent-hidden',
    source: null,
    systemState: 'in_progress',
    confidential: false,
    commentsCount: 0,
    subtasksCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    customFields: {},
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  } as TaskListRow;
}

/** Unit-тесты `TaskDtoMapper.toListItems` — маскировка `nodeId` и невидимого `parentId` (#1794). */
describe('TaskDtoMapper (closed project masking)', () => {
  const actor = { id: 'u-ext', permissions: [] };

  const makeMapper = (projects: Record<string, unknown>) =>
    new TaskDtoMapper(
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      {
        typeRefs: vi.fn().mockResolvedValue([]),
        stagesByIds: vi.fn().mockResolvedValue([]),
      } as never,
      projects as never,
    );

  it('использует taskProjectRefsFor и маскирует nodeId и невидимый parentId для внешнего участника', async () => {
    const lockedRef: ProjectRef = {
      id: 'p-secret',
      code: null,
      name: 'Подбор персонала',
      color: 'blue',
      visibility: 'secret',
      accessible: false,
    };
    const projects = {
      taskProjectRefsFor: vi.fn().mockResolvedValue([lockedRef]),
      refsFor: vi.fn().mockResolvedValue([]),
    };
    const mapper = makeMapper(projects);

    const items = await mapper.toListItems(
      [makeRow({ parentId: 't-parent-hidden' }), makeRow({ id: 't-2', parentId: 't-parent-vis' })],
      undefined,
      actor,
      new Set(['t-parent-vis']),
    );

    expect(projects.taskProjectRefsFor).toHaveBeenCalledWith(actor, ['p-secret']);
    expect(items[0]!.project).toEqual(lockedRef);
    expect(items[0]!.nodeId).toBeNull();
    expect(items[0]!.parentId).toBeNull();
    expect(items[1]!.parentId).toBe('t-parent-vis');
  });

  it('сохраняет nodeId для доступного проекта и откатывается на refsFor при отсутствии taskProjectRefsFor', async () => {
    const openRef: ProjectRef = {
      id: 'p-open',
      code: 'PRJ-1',
      name: 'Открытый проект',
      color: 'green',
      visibility: 'open',
      accessible: true,
    };
    const projects = {
      refsFor: vi.fn().mockResolvedValue([openRef]),
    };
    const mapper = makeMapper(projects);

    const items = await mapper.toListItems(
      [makeRow({ projectId: 'p-open', nodeId: 'n-open', parentId: null })],
      undefined,
      actor,
    );

    expect(projects.refsFor).toHaveBeenCalledWith(actor, ['p-open']);
    expect(items[0]!.nodeId).toBe('n-open');
  });

  it('отдаёт observers, attachmentsCount и данные видимого родителя, но маскирует скрытого и удалённого родителя (#1901)', async () => {
    const stagesByIds = vi.fn().mockResolvedValue([
      {
        id: 'stage-1',
        workflowId: 'wf-1',
        code: 'active',
        name: 'В работе',
        color: 'info',
        sortOrder: 1,
        systemState: 'active',
        outcome: null,
        isInitial: false,
        archivedAt: null,
      },
      {
        id: 'stage-parent-vis',
        workflowId: 'wf-1',
        code: 'review',
        name: 'На утверждении',
        color: 'warning',
        sortOrder: 2,
        systemState: 'review',
        outcome: null,
        isInitial: false,
        archivedAt: null,
      },
    ]);
    const findRefs = vi.fn().mockResolvedValue([
      { id: 'u-1', displayName: 'Постановщик А.', avatarUrl: null },
      { id: 'u-2', displayName: 'Исполнитель Б.', avatarUrl: null },
      { id: 'u-co', displayName: 'Соисполнитель В.', avatarUrl: null },
      { id: 'u-obs', displayName: 'Наблюдатель Г.', avatarUrl: null },
    ]);
    const mapper = new TaskDtoMapper(
      { findRefs } as never,
      { typeRefs: vi.fn().mockResolvedValue([]), stagesByIds } as never,
      { refsFor: vi.fn().mockResolvedValue([]) } as never,
    );

    const rows = [
      makeRow({
        id: 't-vis',
        projectId: null,
        parentId: 'p-vis',
        participants: [
          { userId: 'u-co', role: 'coexecutor' },
          { userId: 'u-obs', role: 'observer' },
        ] as never,
        parent: {
          number: 501,
          title: 'Видимый родитель',
          stageId: 'stage-parent-vis',
          deletedAt: null,
        },
        _count: { attachments: 3 },
      } as Partial<TaskListRow>),
      makeRow({
        id: 't-hidden',
        projectId: null,
        parentId: 'p-secret',
        parent: {
          number: 502,
          title: 'Секретный родитель',
          stageId: 'stage-parent-secret',
          deletedAt: null,
        },
      } as Partial<TaskListRow>),
      makeRow({
        id: 't-deleted',
        projectId: null,
        parentId: 'p-deleted',
        parent: {
          number: 503,
          title: 'Удалённый родитель',
          stageId: 'stage-parent-vis',
          deletedAt: new Date('2026-12-24T00:00:00.000Z'),
        },
      } as Partial<TaskListRow>),
    ];

    const items = await mapper.toListItems(rows, undefined, actor, new Set(['p-vis', 'p-deleted']));

    // Стадия скрытого родителя не запрашивается в каталоге.
    expect(stagesByIds).toHaveBeenCalledWith(['stage-1', 'stage-parent-vis']);

    expect(items[0]!.participants.map((u) => u.id)).toEqual(['u-co']);
    expect(items[0]!.observers?.map((u) => u.id)).toEqual(['u-obs']);
    expect(items[0]!.attachmentsCount).toBe(3);
    expect(items[0]!.parentNumber).toBe(501);
    expect(items[0]!.parentTitle).toBe('Видимый родитель');
    expect(items[0]!.parentStageName).toBe('На утверждении');

    expect(items[1]!.parentId).toBeNull();
    expect(items[1]!.parentNumber).toBeNull();
    expect(items[1]!.parentTitle).toBeNull();
    expect(items[1]!.parentStageName).toBeNull();

    expect(items[2]!.parentNumber).toBeNull();
    expect(items[2]!.parentTitle).toBeNull();
    expect(items[2]!.parentStageName).toBeNull();
  });
});
