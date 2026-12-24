// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
  feedUrl: (stageId: string, cursor: string | null, limit: number) => string | null;
  hasActiveOverlay?: boolean;
};

const { state } = vi.hoisted(() => ({
  state: {
    captured: null as BoardProps | null,
    stages: [] as unknown[],
    ready: false,
    items: [] as unknown[],
    hasActiveOverlay: false,
  },
}));

vi.mock('../../../shared/ui/board/use-kanban-board.js', () => ({
  useKanbanBoard: (props: BoardProps) => {
    state.captured = props;
    return {
      ready: state.ready,
      synced: state.ready,
      items: state.items,
      stageList: state.stages,
      cursors: {},
      loadingMore: {},
      loadMore: vi.fn(),
      sensors: [],
      collision: vi.fn(),
      measuring: {},
      autoScroll: false,
      dndHandlers: {},
      numberById: new Map(),
      active: null,
      insertNewTask: vi.fn(),
    };
  },
}));
vi.mock('../../../shared/api/task-stages.js', () => ({
  useTaskStages: () => ({ data: state.stages, isLoading: false, isPlaceholderData: false }),
}));
vi.mock('./use-kanban-actions.js', () => ({
  useKanbanActions: () => ({
    busyTaskId: null,
    hasActiveOverlay: state.hasActiveOverlay,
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
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));

afterEach(cleanup);

describe('TaskKanban — серверный поиск и режимы колонок (#956, #438)', () => {
  const sampleStages = [
    {
      id: 's-1',
      name: 'На согласовании',
      order: 0,
      systemState: 'backlog',
      color: 'warning',
      outcome: null,
      typeId: 't-1',
      count: 1,
      overdueCount: 0,
    },
    {
      id: 's-2',
      name: 'Согласовано',
      order: 1,
      systemState: 'closed',
      color: 'success',
      outcome: 'success',
      typeId: 't-1',
      count: 1,
      overdueCount: 0,
    },
  ];

  afterEach(() => {
    state.stages = [];
    state.ready = false;
    state.items = [];
    state.hasActiveOverlay = false;
  });

  it('search уходит в фид колонки и в ветку ключа доски', () => {
    state.stages = sampleStages;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TaskKanban mode="my_actions" search="Смета" />
      </QueryClientProvider>,
    );
    expect(state.captured).not.toBeNull();

    expect(state.captured?.queryKey).toEqual(tasksKeys.kanban('board:my_actions', 'Смета'));
    expect(state.captured?.feedUrl('system:backlog', null, 50)).toBe(
      '/tasks?view=kanban&mode=my_actions&limit=50&stageId=s-1&search=%D0%A1%D0%BC%D0%B5%D1%82%D0%B0&includePrimaryAction=true',
    );
  });

  it('без поиска — канонический ключ и URL без search; для пустой системной колонки возвращает null', () => {
    state.stages = sampleStages;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TaskKanban mode="my_actions" />
      </QueryClientProvider>,
    );

    expect(state.captured?.queryKey).toEqual(tasksKeys.kanban('board:my_actions'));
    expect(state.captured?.feedUrl('system:backlog', 'c-1', 50)).toBe(
      '/tasks?view=kanban&mode=my_actions&limit=50&stageId=s-1&cursor=c-1&includePrimaryAction=true',
    );
    expect(state.captured?.feedUrl('system:active', null, 50)).toBeNull();
  });

  it('в режиме «Все типы» рендерит системные колонки и бейдж реального статуса на карточке (#438)', () => {
    state.stages = sampleStages;
    state.ready = true;
    state.items = [
      {
        id: 'task-1',
        number: 7,
        title: 'Переработка',
        type: {
          id: 't-1',
          code: 'overtime',
          name: 'Переработка',
          icon: 'calendar-clock',
          color: 'warning',
        },
        stage: {
          id: 's-1',
          name: 'На согласовании',
          order: 0,
          systemState: 'backlog',
          color: 'warning',
          outcome: null,
        },
        priority: 'normal',
        deadline: null,
        project: null,
        assignee: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        creator: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        checklistDone: 0,
        checklistTotal: 0,
        commentsCount: 0,
        spentMinutes: 0,
      },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TaskKanban mode="my_actions" />
      </QueryClientProvider>,
    );
    // Системная колонка «Ожидание», а реальный статус «На согласовании» — бейджем на карточке.
    expect(container.textContent).toContain('Ожидание');
    expect(container.querySelector('[data-card-stage-badge]')?.textContent).toContain(
      'На согласовании',
    );
    expect(container.textContent).toContain('Переработка');
  });

  it('при выбранном типе показывает реальные колонки маршрута без дубля бейджа статуса', () => {
    state.stages = sampleStages;
    state.ready = true;
    state.items = [
      {
        id: 'task-1',
        number: 7,
        title: 'Переработка',
        type: {
          id: 't-1',
          code: 'overtime',
          name: 'Переработка',
          icon: 'calendar-clock',
          color: 'warning',
        },
        stage: {
          id: 's-1',
          name: 'На согласовании',
          order: 0,
          systemState: 'backlog',
          color: 'warning',
          outcome: null,
        },
        priority: 'normal',
        deadline: null,
        project: null,
        assignee: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        creator: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        checklistDone: 0,
        checklistTotal: 0,
        commentsCount: 0,
        spentMinutes: 0,
      },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TaskKanban mode="my_actions" typeId="t-1" />
      </QueryClientProvider>,
    );
    expect(container.textContent).toContain('На согласовании');
    expect(container.textContent).toContain('Согласовано');
    expect(container.querySelector('[data-card-stage-badge]')).toBeNull();
  });

  it('при активном оверлее действий отключает DnD и пробрасывает hasActiveOverlay в движок доски', () => {
    state.stages = sampleStages;
    state.ready = true;
    state.hasActiveOverlay = true;
    state.items = [
      {
        id: 'task-1',
        number: 7,
        title: 'Переработка',
        type: {
          id: 't-1',
          code: 'overtime',
          name: 'Переработка',
          icon: 'calendar-clock',
          color: 'warning',
        },
        stage: {
          id: 's-1',
          name: 'На согласовании',
          order: 0,
          systemState: 'backlog',
          color: 'warning',
          outcome: null,
        },
        priority: 'normal',
        deadline: null,
        project: null,
        assignee: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        creator: { id: 'u-1', displayName: 'Иван', avatarUrl: null },
        checklistDone: 0,
        checklistTotal: 0,
        commentsCount: 0,
        spentMinutes: 0,
      },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TaskKanban mode="my_actions" typeId="t-1" />
      </QueryClientProvider>,
    );
    expect(state.captured?.hasActiveOverlay).toBe(true);
    // При активном оверлее DnD отключён: карточка не имеет cursor-grab и атрибутов sortable.
    expect(container.querySelector('.cursor-grab')).toBeNull();
    expect(container.querySelector('[aria-roledescription="sortable"]')).toBeNull();
    expect(container.querySelector('.cursor-default')).not.toBeNull();
  });
});
