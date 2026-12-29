import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type Paginated, type TaskListItem } from '@nodus/contracts';

import { projectsKeys } from '../api/projects-list.js';
import { lettersKeys } from '../api/letters-keys.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { userRelationsKeys } from '../api/user-relations.js';
import { kanbanColumnKey } from '../lib/board/kanban-column-key.js';
import type { EchoAwareBatcher, PushOptions } from './echo-batcher.js';
import type { InvalidationTier } from './invalidation-batcher.js';
import { pushTaskKeys } from './task-invalidation.js';

type Pushed = [unknown[], InvalidationTier, PushOptions | undefined];

function recordingBatcher(): { batcher: EchoAwareBatcher; keys: Pushed[] } {
  const keys: Pushed[] = [];
  return {
    keys,
    batcher: {
      push: (key, tier, options) => keys.push([[...key], tier, options]),
      flush: () => {},
      dispose: () => {},
    },
  };
}

const has = (keys: Pushed[], key: readonly unknown[]): boolean =>
  keys.some(([k]) => JSON.stringify(k) === JSON.stringify(key));

const page = (...ids: string[]): Paginated<TaskListItem> => ({
  items: ids.map((id) => ({ id }) as TaskListItem),
  nextCursor: null,
});
/** Колонка с продолжением: дальше первой страницы есть догружаемые карточки. */
const longPage = (...ids: string[]): Paginated<TaskListItem> => ({
  ...page(...ids),
  nextCursor: 'c',
});

const PERSONAL = tasksKeys.kanban('personal');
const PROJECT = tasksKeys.kanban('project:p1');

/** Создаёт изолированный QueryClient без автоповторов для юнит-тестов инвалидации. */
const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Две открытые доски: «Мой план» (колонки m1..m4) и проектная (s1..s4). */
function boardsInCache(): QueryClient {
  const client = makeClient();
  client.setQueryData(kanbanColumnKey(PERSONAL, 'm1'), page('t1', 't2'));
  client.setQueryData(kanbanColumnKey(PERSONAL, 'm2'), page('t3'));
  client.setQueryData(kanbanColumnKey(PERSONAL, 'm3'), longPage('t5'));
  client.setQueryData(kanbanColumnKey(PERSONAL, 'm4'), page());
  client.setQueryData(kanbanColumnKey(PROJECT, 's1'), page('t1'));
  client.setQueryData(kanbanColumnKey(PROJECT, 's2'), page());
  client.setQueryData(kanbanColumnKey(PROJECT, 's3'), page('t4'));
  client.setQueryData(kanbanColumnKey(PROJECT, 's4'), page());
  return client;
}

const kanbanKeys = (keys: Pushed[]) =>
  keys.filter(([k]) => k[1] === 'kanban').map(([k]) => JSON.stringify(k));

describe('pushTaskKeys (#311, #317)', () => {
  it('деталь и переходы уходят в очередь всегда: своё эхо гасит батчер по автору события, а не роутер (#1051)', () => {
    // Прежде роутер держал свой гейт «свежая мутация» и глушил им и правку
    // коллеги; гашение живёт в одном месте — echo-batcher + метка инвалидации.
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(
      batcher,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      'task.stage_changed',
      { taskId: 't-fresh', fromStageId: 's1', toStageId: 's2' },
    );
    expect(has(keys, tasksKeys.detail('t-fresh'))).toBe(true);
    expect(has(keys, tasksKeys.transitions('t-fresh'))).toBe(true);
    expect(has(keys, tasksKeys.actions('t-fresh'))).toBe(true);
    expect(has(keys, tasksKeys.listPages())).toBe(true);
    // Вкладка «Задачи» карточки сотрудника — тот же журнал «от человека»
    // (#1036): событие накрывает её строки и счётчик без перезахода.
    expect(has(keys, userRelationsKeys.tasksAll())).toBe(true);
  });

  it('формульная запись перечитывает деталь даже у автора (пересчёт после ответа)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cancel = vi.spyOn(client, 'cancelQueries');
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, client, 'task.updated', {
      taskId: 't-formula',
      formulaWrite: true,
    });
    // Обычная инвалидация дедупится об in-flight refetch и отдаёт прошлое
    // значение — формульная запись обязана отменить его и перечитать заново.
    expect(cancel).toHaveBeenCalledWith({ queryKey: tasksKeys.detail('t-formula') });
    // Переходы — тоже без гашения как своё эхо: гейты читают пересчитанные поля.
    const transitions = keys.find(
      ([k]) => JSON.stringify(k) === JSON.stringify(tasksKeys.transitions('t-formula')),
    );
    expect(transitions?.[2]).toEqual({ force: true });
  });

  it('task.relation_changed обновляет список связей своей карточки', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(
      batcher,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      'task.relation_changed',
      { taskId: 't1' },
    );
    expect(has(keys, tasksKeys.relations('t1'))).toBe(true);
    expect(has(keys, tasksKeys.detail('t1'))).toBe(true);
  });

  it('прочие события связей не трогают, ветки — через фабрику branchAll', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(
      batcher,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      'task.updated',
      { taskId: 't1' },
    );
    expect(has(keys, tasksKeys.relations('t1'))).toBe(false);
    expect(has(keys, tasksKeys.branchAll())).toBe(true);
  });

  it('task.holders_changed (#438, #2018): обновляет бейдж, стадии, доску, список, вкладку и деталь', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, new QueryClient(), TASK_EVENTS.HOLDERS_CHANGED, { taskId: 't1' });
    expect(keys).toEqual([
      [[...tasksKeys.counters()], 'list', { force: true }],
      [[...tasksKeys.stages()], 'list', undefined],
      [[...tasksKeys.kanbanAll()], 'list', undefined],
      [[...tasksKeys.listPages()], 'list', undefined],
      [['tasks', 'assignee'], 'list', undefined],
      [[...tasksKeys.detail('t1')], 'feed', undefined],
      [[...tasksKeys.actions('t1')], 'feed', undefined],
      [[...tasksKeys.transitions('t1')], 'feed', undefined],
    ]);
  });

  it('агрегаты дерева структуры (#467): перезапрос на события, меняющие узлы', () => {
    for (const type of [
      'task.created',
      'task.updated',
      'task.stage_changed',
      'task.status_changed',
      'task.completed',
      'task.deleted',
      'task.time_logged',
      'task.timer_stopped',
    ]) {
      const { batcher, keys } = recordingBatcher();
      pushTaskKeys(
        batcher,
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        type,
        { taskId: 't1' },
      );
      expect(has(keys, projectsKeys.structures()), type).toBe(true);
    }
    // Состав участников на агрегаты узлов не влияет — лишнего запроса нет.
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(
      batcher,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      'task.assigned',
      { taskId: 't1' },
    );
    expect(has(keys, projectsKeys.structures())).toBe(false);
  });

  it('блок «Поручения» писем (#463): событие задачи перечитывает все открытые блоки', () => {
    // Из события задачи не видно, из какого письма она создана: поручение —
    // обычная задача, а блок «Поручения» живёт в карточке письма.
    for (const type of [
      'task.created',
      'task.updated',
      'task.stage_changed',
      'task.assigned',
      'task.participants_changed',
      'task.time_logged',
      'task.deleted',
    ]) {
      const { batcher, keys } = recordingBatcher();
      pushTaskKeys(
        batcher,
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        type,
        { taskId: 't1' },
      );
      expect(has(keys, lettersKeys.assignmentsAll()), type).toBe(true);
    }
    // Личный перенос и просрочка карточку письма не трогают.
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(
      batcher,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      'task.personal_stage_changed',
      { taskId: 't1', stageId: 'm1' },
    );
    expect(has(keys, lettersKeys.assignmentsAll())).toBe(false);
  });

  it('task.timer_stopped с { hidden: true } без taskId принудительно инвалидирует tasksKeys.timer()', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, makeClient(), TASK_EVENTS.TIMER_STOPPED, { hidden: true });
    expect(keys).toContainEqual([[...tasksKeys.timer()], 'feed', { force: true }]);
    expect(has(keys, ['dashboard-widget'])).toBe(true);
  });
});

describe('pushTaskKeys: точечные колонки досок (#322)', () => {
  it('правка карточки — только колонки, где она лежит; счётчики не трогаются', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, boardsInCache(), 'task.checklist_changed', { taskId: 't1' });
    expect(kanbanKeys(keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(PERSONAL, 'm1')),
        JSON.stringify(kanbanColumnKey(PROJECT, 's1')),
      ].sort(),
    );
    expect(has(keys, tasksKeys.counters())).toBe(false);
    expect(has(keys, tasksKeys.stages())).toBe(false);
  });

  it('смена стадии — старая и новая колонки (даже без карточки в кэше) + счётчики', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, boardsInCache(), 'task.stage_changed', {
      taskId: 't4',
      fromStageId: 's3',
      toStageId: 's4',
    });
    // «Мой план» карточки в первых страницах не держит — только колонка с
    // продолжением m3 (возможная догрузка).
    expect(kanbanKeys(keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(PERSONAL, 'm3')),
        JSON.stringify(kanbanColumnKey(PROJECT, 's3')),
        JSON.stringify(kanbanColumnKey(PROJECT, 's4')),
      ].sort(),
    );
    expect(has(keys, tasksKeys.counters())).toBe(true);
    expect(has(keys, tasksKeys.stages())).toBe(true);
  });

  it('перенос в «Моём плане» — колонка-источник по кэшу + колонка назначения', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, boardsInCache(), 'task.personal_stage_changed', {
      taskId: 't3',
      stageId: 'm4',
    });
    expect(kanbanKeys(keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(PERSONAL, 'm2')),
        JSON.stringify(kanbanColumnKey(PERSONAL, 'm4')),
      ].sort(),
    );
  });

  it('колонку не вычислить (новая задача, новый участник) — доски целиком', () => {
    for (const type of ['task.created', 'task.participants_changed', 'task.assigned']) {
      const { batcher, keys } = recordingBatcher();
      pushTaskKeys(batcher, boardsInCache(), type, { taskId: 't9' });
      expect(has(keys, tasksKeys.kanbanAll()), type).toBe(true);
    }
  });

  it('карточки нет в первых страницах доски — колонки этой доски с продолжением (догрузки)', () => {
    for (const type of ['task.updated', 'task.deleted', 'task.checklist_changed']) {
      const { batcher, keys } = recordingBatcher();
      // t4 — на проектной доске (s3), на «Моём плане» её нет в первых страницах:
      // там она может прятаться только в догрузке колонки m3.
      pushTaskKeys(batcher, boardsInCache(), type, { taskId: 't4' });
      expect(kanbanKeys(keys).sort(), type).toEqual(
        [
          JSON.stringify(kanbanColumnKey(PERSONAL, 'm3')),
          JSON.stringify(kanbanColumnKey(PROJECT, 's3')),
        ].sort(),
      );
      expect(has(keys, tasksKeys.kanbanAll()), type).toBe(false);
    }
  });

  it('срок изменён — счётчики «просрочено» пересчитываются; заголовок — нет', () => {
    const deadline = recordingBatcher();
    pushTaskKeys(deadline.batcher, boardsInCache(), 'task.updated', {
      taskId: 't1',
      fields: ['deadline'],
    });
    expect(has(deadline.keys, tasksKeys.stages())).toBe(true);

    const title = recordingBatcher();
    pushTaskKeys(title.batcher, boardsInCache(), 'task.updated', {
      taskId: 't1',
      fields: ['title'],
    });
    expect(has(title.keys, tasksKeys.stages())).toBe(false);
  });

  it('смена стадии подзадачи с parentId обновляет карточку, кнопки и колонку родителя (#1441)', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, boardsInCache(), 'task.stage_changed', {
      taskId: 'sub-99',
      parentId: 't1',
      fromStageId: 's2',
      toStageId: 's3',
    });
    expect(has(keys, tasksKeys.detail('t1'))).toBe(true);
    expect(has(keys, tasksKeys.transitions('t1'))).toBe(true);
    expect(has(keys, tasksKeys.actions('t1'))).toBe(true);
    // Колонка s1 содержит родителя t1 — она тоже должна перечитаться.
    expect(kanbanKeys(keys)).toContain(JSON.stringify(kanbanColumnKey(PROJECT, 's1')));
  });

  it('в режиме «Все типы» (system:<state>) обновляет целевую системную колонку по toState (#1441)', () => {
    const client = new QueryClient();
    const ALL_TYPES = tasksKeys.kanban('global');
    client.setQueryData(kanbanColumnKey(ALL_TYPES, 'system:active'), {
      items: [{ id: 't1' }],
      nextCursor: null,
    });
    client.setQueryData(kanbanColumnKey(ALL_TYPES, 'system:done'), {
      items: [],
      nextCursor: null,
    });
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, client, 'task.stage_changed', {
      taskId: 't1',
      fromStageId: 'uuid-work',
      toStageId: 'uuid-review',
      fromState: 'active',
      toState: 'done',
    });
    expect(kanbanKeys(keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(ALL_TYPES, 'system:active')),
        JSON.stringify(kanbanColumnKey(ALL_TYPES, 'system:done')),
      ].sort(),
    );
  });
});
