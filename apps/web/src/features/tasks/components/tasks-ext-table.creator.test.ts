import { describe, expect, it } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import {
  GROUPABLE_SYSTEM_FIELDS,
  listFieldOfColumn,
} from '../../../shared/views/list-ext/list-ext-query.js';
import { taskRowValue } from '../../../shared/views/list-ext/list-field-values.js';
import { buildTaskGroupNames } from './tasks-ext-table.js';

/** Unit-тесты поддержки поля «Постановщик» (`creator`) в таблице задач (#1916, W1-01-2). */
describe('TasksExtTable / list-ext — поле «Постановщик» (creator, #1916)', () => {
  const row = {
    id: 't-1',
    number: 1,
    title: 'Задача',
    stage: { id: 'st-1', name: 'В работе', order: 0, systemState: 'active', color: 'info' },
    type: {
      id: 'tp-1',
      code: 'task',
      name: 'Стандартный',
      category: 'task',
      icon: 'file',
      color: 'neutral',
    },
    creator: { id: 'u-creator', displayName: 'Постановщик Сидоров', avatarUrl: null },
    assignee: { id: 'u-assignee', displayName: 'Исполнитель Петров', avatarUrl: null },
    project: null,
    nodeId: null,
    deadline: null,
    customFields: {},
  } as unknown as TaskListItem;

  it('разрешает серверную сортировку и группировку по creator и строит подпись группы', () => {
    expect(listFieldOfColumn('creator', 'task')).toBe('creator');
    expect(GROUPABLE_SYSTEM_FIELDS.task).toContain('creator');
    expect(taskRowValue(row, 'creator')).toBe('u-creator');
    expect(buildTaskGroupNames([row]).get('u-creator')).toBe('Постановщик Сидоров');
  });
});
