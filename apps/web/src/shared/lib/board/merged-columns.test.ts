import { describe, expect, it } from 'vitest';
import type { TaskStageWithCount } from '@nodus/contracts';

import {
  buildSystemStateColumns,
  groupColumnsByState,
  mergeKanbanColumns,
  mergedColumnAxis,
  targetStagesForTask,
} from './merged-columns.js';

/** Unit-тесты объединения статусов маршрутов в колонки канбана (#438). */
describe('mergeKanbanColumns (#438)', () => {
  const mkStage = (over: Partial<TaskStageWithCount>): TaskStageWithCount => ({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'В работе',
    order: 1,
    systemState: 'active',
    color: 'info',
    outcome: null,
    count: 0,
    overdueCount: 0,
    typeId: 't-1',
    typeName: 'Задача',
    ...over,
  });

  it('объединяет одинаковые имена внутри одного этапа и разделяет разные этапы', () => {
    const stages = [
      mkStage({
        id: 's-1',
        name: 'В работе',
        systemState: 'active',
        count: 2,
        overdueCount: 1,
        typeId: 't-1',
      }),
      mkStage({
        id: 's-2',
        name: ' в   работе ',
        systemState: 'active',
        count: 3,
        overdueCount: 0,
        typeId: 't-2',
      }),
      mkStage({ id: 's-3', name: 'В работе', systemState: 'paused', count: 1, typeId: 't-2' }),
      mkStage({ id: 's-4', name: 'Новая', systemState: 'backlog', count: 0, typeId: 't-1' }),
    ];

    const merged = mergeKanbanColumns(stages, { hideEmpty: true });
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      name: 'В работе',
      systemState: 'active',
      count: 5,
      overdueCount: 1,
      stageIds: ['s-1', 's-2'],
    });
    expect(merged[1]).toMatchObject({
      id: 's-3',
      systemState: 'paused',
      count: 1,
      stageIds: ['s-3'],
    });
    expect(targetStagesForTask(merged[0]!, 't-2').map((s) => s.id)).toEqual(['s-2']);
  });

  it('показывает пустые колонки при фильтре по одному типу и группирует по порядку этапов', () => {
    const stages = [
      mkStage({ id: 's-done', name: 'Готово', systemState: 'closed', order: 3, count: 0 }),
      mkStage({ id: 's-new', name: 'Новая', systemState: 'backlog', order: 0, count: 1 }),
      mkStage({ id: 's-work', name: 'В работе', systemState: 'active', order: 1, count: 0 }),
    ];

    const all = mergeKanbanColumns(stages, { hideEmpty: false });
    expect(all.map((c) => c.id)).toEqual(['s-new', 's-work', 's-done']);

    const groups = groupColumnsByState(all);
    expect(groups.map((g) => g.state)).toEqual(['backlog', 'active', 'closed']);

    const axis = mergedColumnAxis(all);
    const task = { id: 'task-1', type: { id: 't-1' }, stage: { id: 's-new' } } as never;
    expect(axis.keyOf(task)).toBe('s-new');
    const moved = axis.withStage(task, all[1]!);
    expect(moved.stage.id).toBe('s-work');
  });

  it('buildSystemStateColumns собирает системные колонки, скрывает пустую Паузу и пустой Итог в Моих действиях', () => {
    const stages = [
      mkStage({ id: 's-new-1', name: 'Новая', systemState: 'backlog', count: 2, typeId: 't-1' }),
      mkStage({
        id: 's-new-2',
        name: 'На согласовании',
        systemState: 'backlog',
        count: 1,
        typeId: 't-2',
      }),
      mkStage({ id: 's-work', name: 'В работе', systemState: 'active', count: 0, typeId: 't-1' }),
      mkStage({ id: 's-pause', name: 'Отложена', systemState: 'paused', count: 0, typeId: 't-1' }),
      mkStage({
        id: 's-done',
        name: 'На проверке',
        systemState: 'done',
        count: 1,
        overdueCount: 0,
        typeId: 't-1',
      }),
      mkStage({ id: 's-closed', name: 'Готово', systemState: 'closed', count: 0, typeId: 't-1' }),
    ];

    const myActionsCols = buildSystemStateColumns(stages, { hideEmptyClosed: true });
    expect(myActionsCols.map((c) => c.id)).toEqual([
      'system:backlog',
      'system:active',
      'system:done',
    ]);
    expect(myActionsCols[0]).toMatchObject({
      count: 3,
      stageIds: ['s-new-1', 's-new-2'],
    });

    const allMineCols = buildSystemStateColumns(stages, { hideEmptyClosed: false });
    expect(allMineCols.map((c) => c.id)).toEqual([
      'system:backlog',
      'system:active',
      'system:done',
      'system:closed',
    ]);

    const axis = mergedColumnAxis(myActionsCols);
    expect(axis.keyOf({ id: 'x', stage: { id: 'unknown', systemState: 'done' } } as never)).toBe(
      'system:done',
    );
  });
});
