import { describe, expect, it } from 'vitest';
import type { TaskBranch, TaskDetail, TaskListItem, TaskStage } from '@nodus/contracts';

import {
  appendTempSubtaskToBranch,
  appendTempSubtaskToDetail,
  branchNodeFromCreated,
  buildTempBranchNode,
  buildTempSubtaskItem,
  initialStageFromCache,
  isTempTaskId,
  removeTempSubtaskFromBranch,
  removeTempSubtaskFromDetail,
  replaceTempSubtaskInBranch,
  replaceTempSubtaskInDetail,
  TEMP_TASK_NUMBER,
} from './task-subtask-optimistic.js';

/** Тесты чистых хелперов оптимистичного дерева и подзадач карточки (#1892). */

const STAGES: TaskStage[] = [
  { id: 'st-work', name: 'В работе', color: 'neutral', systemState: 'active', order: 2 },
  { id: 'st-new', name: 'Новая', color: 'neutral', systemState: 'backlog', order: 1 },
] as unknown as TaskStage[];

const makeBranch = (): TaskBranch => ({
  root: {
    id: 'root-1',
    number: 10,
    title: 'Корень',
    hidden: false,
    stageName: 'В работе',
    stageColor: 'neutral',
    systemState: 'active',
    children: [
      {
        id: 'child-1',
        number: 11,
        title: 'Подзадача 1',
        hidden: false,
        stageName: 'Новая',
        stageColor: 'neutral',
        systemState: 'backlog',
        children: [],
      },
    ],
  },
});

const makeCreated = (id: string, number: number, title: string): TaskListItem =>
  ({
    id,
    number,
    title,
    stage: STAGES[1],
    parentId: 'child-1',
  }) as unknown as TaskListItem;

const makeDetail = (): TaskDetail =>
  ({
    id: 'child-1',
    number: 11,
    title: 'Подзадача 1',
    type: { id: 'type-1', code: 'task', name: 'Задача' },
    stage: STAGES[0],
    creator: { id: 'u-0', displayName: 'Автор', avatarUrl: null },
    subtasks: [],
  }) as unknown as TaskDetail;

describe('task-subtask-optimistic (#1892)', () => {
  it('выбирает backlog-стадию из кэша и распознаёт temp-префикс', () => {
    expect(isTempTaskId('temp-abc')).toBe(true);
    expect(isTempTaskId('uuid-real')).toBe(false);
    expect(initialStageFromCache(STAGES)?.id).toBe('st-new');
    expect(initialStageFromCache([])).toBeNull();
    expect(initialStageFromCache(undefined)).toBeNull();
  });

  it('добавляет, заменяет без дублей и удаляет temp-узел на произвольной глубине дерева', () => {
    const branch = makeBranch();
    const temp = buildTempBranchNode('temp-1', 'Черновик', STAGES[1]!);
    expect(temp.number).toBe(TEMP_TASK_NUMBER);

    // Чужой parentId возвращает ту же ссылку (без лишнего ререндера).
    expect(appendTempSubtaskToBranch(branch, 'missing', temp)).toBe(branch);

    const appended = appendTempSubtaskToBranch(branch, 'child-1', temp)!;
    expect(appended.root.children[0]!.children).toHaveLength(1);
    expect(appended.root.children[0]!.children[0]!.id).toBe('temp-1');

    // Повторное добавление того же tempId — идемпотентно.
    expect(appendTempSubtaskToBranch(appended, 'child-1', temp)).toBe(appended);

    // Замена на реальный узел сервера.
    const realNode = branchNodeFromCreated(makeCreated('real-1', 42, 'Черновик'));
    const replaced = replaceTempSubtaskInBranch(appended, 'child-1', 'temp-1', realNode)!;
    expect(replaced.root.children[0]!.children[0]).toMatchObject({ id: 'real-1', number: 42 });

    // Если temp-узел был смыт промежуточным GET, upsert всё равно вставляет реальный узел.
    const upserted = replaceTempSubtaskInBranch(branch, 'child-1', 'temp-gone', realNode)!;
    expect(upserted.root.children[0]!.children.map((c) => c.id)).toEqual(['real-1']);
    expect(replaceTempSubtaskInBranch(upserted, 'child-1', 'temp-gone', realNode)).toBe(upserted);

    // Если real-1 уже пришёл по WS до onSuccess — дубль не создаётся, temp-2 вычищается.
    const withWsAndTemp = appendTempSubtaskToBranch(
      replaced,
      'child-1',
      buildTempBranchNode('temp-2', 'Черновик', STAGES[1]!),
    )!;
    const deduped = replaceTempSubtaskInBranch(withWsAndTemp, 'child-1', 'temp-2', realNode)!;
    expect(deduped.root.children[0]!.children.map((c) => c.id)).toEqual(['real-1']);

    // Точечное удаление при ошибке сохраняет соседние узлы.
    const withTwo = appendTempSubtaskToBranch(
      replaced,
      'child-1',
      buildTempBranchNode('temp-err', 'Упадёт', STAGES[1]!),
    )!;
    const afterErr = removeTempSubtaskFromBranch(withTwo, 'temp-err')!;
    expect(afterErr.root.children[0]!.children.map((c) => c.id)).toEqual(['real-1']);
    expect(removeTempSubtaskFromBranch(afterErr, 'temp-unknown')).toBe(afterErr);
  });

  it('обновляет TaskDetail.subtasks: вставка, замена с защитой от WS-дубля и точечный откат', () => {
    const detail = makeDetail();
    const temp = buildTempSubtaskItem('temp-1', detail, 'Новая', STAGES[1]!, {
      id: 'me',
      email: 'me@nodus.by',
      displayName: 'Я',
      permissions: [],
    });
    expect(temp.number).toBe(TEMP_TASK_NUMBER);
    expect(temp.assignee?.id).toBe('me');

    const appended = appendTempSubtaskToDetail(detail, temp)!;
    expect(appended.subtasks.map((s) => s.id)).toEqual(['temp-1']);

    const real = makeCreated('real-1', 55, 'Новая');
    const replaced = replaceTempSubtaskInDetail(appended, 'temp-1', real)!;
    expect(replaced.subtasks.map((s) => s.id)).toEqual(['real-1']);

    // Если temp был смыт промежуточным рефечем, upsert вставляет realItem без дублей.
    const upsertedDetail = replaceTempSubtaskInDetail(detail, 'temp-gone', real)!;
    expect(upsertedDetail.subtasks.map((s) => s.id)).toEqual(['real-1']);
    expect(replaceTempSubtaskInDetail(upsertedDetail, 'temp-gone', real)).toBe(upsertedDetail);

    // Дедупликация при раннем WS.
    const withBoth = appendTempSubtaskToDetail(
      replaced,
      buildTempSubtaskItem('temp-2', detail, 'Новая', STAGES[1]!, null),
    )!;
    expect(replaceTempSubtaskInDetail(withBoth, 'temp-2', real)!.subtasks.map((s) => s.id)).toEqual(
      ['real-1'],
    );

    // Откат не трогает реальные подзадачи.
    expect(removeTempSubtaskFromDetail(withBoth, 'temp-2')!.subtasks.map((s) => s.id)).toEqual([
      'real-1',
    ]);
    expect(removeTempSubtaskFromDetail(replaced, 'temp-missing')).toBe(replaced);
  });
});
