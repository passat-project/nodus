// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { TaskKanban } from './task-kanban.js';

/**
 * #956 / #438: колонки канбана «Задач» курсорные — поиск обязан сужать фид
 * на сервере (`search` в URL и отдельная ветка ключа), а не фильтровать
 * загруженные карточки. DnD при активном поиске выключен — урезанный набор
 * дал бы ложные индексы переноса.
 */

// Заглушка ResizeObserver для jsdom: BoardScroller отслеживает ширину контейнера.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

type BoardProps = {
  queryKey: readonly unknown[];
  feedUrl: (stageId: string, cursor: string | null, limit: number) => string;
};

const { state } = vi.hoisted(() => ({
  state: { captured: null as BoardProps | null },
}));

vi.mock('../../../shared/ui/board/use-kanban-board.js', () => ({
  useKanbanBoard: (props: BoardProps) => {
    state.captured = props;
    return { ready: false, items: [], stageList: [] };
  },
}));
vi.mock('../../../shared/api/task-stages.js', () => ({
  useTaskStages: () => ({ data: [], isLoading: false }),
}));
vi.mock('./use-kanban-actions.js', () => ({
  useKanbanActions: () => ({
    busyTaskId: null,
    handleBoardMove: vi.fn(),
    runPrimaryAction: vi.fn(),
    dialogs: null,
  }),
}));
vi.mock('../../../shared/tasks/quick-create.js', () => ({ useQuickCreate: () => ({}) }));
vi.mock('../../../shared/views/task-card-fields.js', () => ({ useTaskCardFields: () => [] }));
vi.mock('../../../shared/views/use-view-fields.js', () => ({
  useViewFields: () => ({ isVisible: () => true, fields: [] }),
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useFilteredList: (rows: unknown[]) => rows,
}));

afterEach(cleanup);

describe('TaskKanban — серверный поиск (#956, #438)', () => {
  it('search уходит в фид колонки и в ветку ключа доски', () => {
    render(<TaskKanban mode="my_actions" search="Смета" />);
    expect(state.captured).not.toBeNull();

    expect(state.captured?.queryKey).toEqual(tasksKeys.kanban('board:my_actions', 'Смета'));
    expect(state.captured?.feedUrl('s-1', null, 50)).toBe(
      '/tasks?view=kanban&mode=my_actions&limit=50&stageId=s-1&search=%D0%A1%D0%BC%D0%B5%D1%82%D0%B0&includePrimaryAction=true',
    );
  });

  it('без поиска — канонический ключ и URL без search', () => {
    render(<TaskKanban mode="my_actions" />);

    expect(state.captured?.queryKey).toEqual(tasksKeys.kanban('board:my_actions'));
    expect(state.captured?.feedUrl('s-1', 'c-1', 50)).toBe(
      '/tasks?view=kanban&mode=my_actions&limit=50&stageId=s-1&cursor=c-1&includePrimaryAction=true',
    );
  });
});
