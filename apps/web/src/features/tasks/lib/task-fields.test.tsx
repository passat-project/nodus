// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { TaskListItem } from '@nodus/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { CellContext } from './task-fields.js';
import { taskListFields } from './task-fields.js';

/**
 * #670: тип задачи виден в журнале «Список» без открытия карточки — значок
 * типа перед названием. Это не колонка (реестр и настройки вида не меняются):
 * значок живёт в ячейке названия и появляется во всех списках задач.
 */

/**
 * Колонки списка задач (кастомизация представлений): значок типа в ячейке
 * названия (#670) плюс отдельная колонка «Тип» — скрыта по умолчанию,
 * включается в настройках вида (#1532).
 */

const USER = { id: 'u1', displayName: 'Тест Тест', avatarUrl: null };

const TYPE = {
  id: '20000000-0000-4000-8000-000000000901',
  code: 'overtime',
  name: 'Переработка',
  category: 'task',
  icon: 'calendar-clock',
  color: 'warning',
} as const;

const STAGE = {
  id: '20000000-0000-4000-8000-000000000001',
  name: 'Новые',
  order: 0,
  systemState: 'backlog',
  color: 'neutral',
  outcome: null,
} as const;

function taskOf(extra: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    number: 100,
    title: 'Согласовать АР',
    type: { ...TYPE },
    stage: { ...STAGE },
    personalStageId: null,
    customFields: {},
    priority: 'normal',
    deadline: null,
    creator: USER,
    assignee: null,
    participants: [],
    project: null,
    parentId: null,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    updatedAt: '2026-09-01T00:00:00Z',
    ...extra,
  } as TaskListItem;
}

function titleOf() {
  return taskListFields.find((field) => field.id === 'title')!;
}

function renderTitle(ctx: CellContext = {}) {
  return render(<span>{titleOf().render(taskOf(), ctx)}</span>);
}

afterEach(cleanup);

describe('taskListFields: значок типа в названии (#670) и колонка типа (#1532)', () => {
  it('колонка названия гибкая и сжимается при переполнении списка', () => {
    expect(titleOf().flex).toBe(true);
  });

  it('колонка «Тип» есть в реестре и скрыта по умолчанию (#1532)', () => {
    const typeColumn = taskListFields.find((field) => field.id === 'type');
    expect(typeColumn).toBeTruthy();
    expect(typeColumn?.defaultVisible).toBe(false);
    // Значение колонки — название типа (как на канбане), сортировка по нему.
    const task = taskOf();
    expect(typeColumn?.sortValue?.(task)).toBe('Переработка');
    render(<span>{typeColumn?.render(task, {})}</span>);
    expect(screen.getByText('Переработка')).toBeTruthy();
  });

  it('ячейка названия показывает значок типа с доступным именем', () => {
    renderTitle();
    expect(screen.getByRole('img', { name: 'Переработка' })).toBeTruthy();
    expect(screen.getByText('Согласовать АР')).toBeTruthy();
  });

  it('сортировка по названию сохранена', () => {
    expect(titleOf().sortValue?.(taskOf())).toBe('Согласовать АР');
  });

  it('свёрнутая ветка сохраняет значок типа и счётчик скрытых потомков', () => {
    const { container } = renderTitle({ branchCollapsed: true, childCount: 2 });
    expect(screen.getByRole('img', { name: 'Переработка' })).toBeTruthy();
    expect(container.textContent).toContain('+2');
  });
});
