// @vitest-environment jsdom
/* eslint-disable nodus-internal/max-lines-warn -- единый сценарный набор вкладки
   «Задачи → Список» проекта: дерево, фоновая автодогрузка, ошибки и сортировка */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  isMobile: true,
  openCard: vi.fn(),
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
  query: {
    pages: [] as { items: TaskListItem[] }[],
    isLoading: false,
    isError: false,
    isPlaceholderData: false,
    hasNextPage: false,
    isFetchingNextPage: false,
  },
}));

const SYSTEM_TYPE = {
  id: '20000000-0000-4000-8000-000000000900',
  code: 'task',
  name: 'Задача',
  category: 'task',
  icon: 'square-check',
  color: 'info',
} as const;

const STAGE = {
  id: 's1',
  name: 'В работе',
  order: 1,
  systemState: 'active',
  color: 'info',
} as const;

function makeTask(
  id: string,
  number: number,
  title: string,
  parentId: string | null = null,
  projectId = 'pr-1',
): TaskListItem {
  return {
    id,
    number,
    title,
    type: SYSTEM_TYPE,
    stage: STAGE,
    personalStageId: null,
    customFields: {},
    priority: 'normal',
    deadline: null,
    creator: { id: 'u1', displayName: 'Тест Тестов', avatarUrl: null },
    assignee: null,
    participants: [],
    project: { id: projectId, code: 'P-1', name: 'Авиаквартал', color: 'blue' },
    parentId,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    updatedAt: '2026-09-01T00:00:00Z',
  };
}

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => h.openCard,
}));
vi.mock('../api/projects-api.js', () => ({
  useProjectTaskPages: () => ({
    data: { pages: h.query.pages },
    isLoading: h.query.isLoading,
    isError: h.query.isError,
    isPlaceholderData: h.query.isPlaceholderData,
    hasNextPage: h.query.hasNextPage,
    isFetchingNextPage: h.query.isFetchingNextPage,
    fetchNextPage: h.fetchNextPage,
    refetch: h.refetch,
  }),
}));
vi.mock('../../../shared/views/task-table-fields.js', () => ({
  useTaskTableFields: () => [
    {
      id: 'number',
      label: '№',
      defaultVisible: true,
      defaultWidth: 64,
      minWidth: 48,
      render: (task: TaskListItem) => <span>{task.number}</span>,
      sortValue: (task: TaskListItem) => task.number,
    },
    {
      id: 'title',
      label: 'Название',
      defaultVisible: true,
      defaultWidth: 280,
      minWidth: 160,
      locked: true,
      render: (task: TaskListItem) => <span>{task.title}</span>,
      sortValue: (task: TaskListItem) => task.title,
    },
  ],
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useFilteredList: (items: TaskListItem[]) => items,
}));
vi.mock('../../../shared/tasks/mobile-task-list-view.js', () => ({
  MobileTaskListView: ({
    tasks,
    isLoading,
    onOpenTask,
  }: {
    tasks: TaskListItem[];
    isLoading: boolean;
    onOpenTask: (id: string) => void;
  }) =>
    isLoading ? (
      <div data-testid="mobile-loading" />
    ) : (
      <div data-testid="mobile-project-tasks">
        {tasks.map((t) => (
          <button key={t.id} type="button" onClick={() => onOpenTask(t.id)}>
            {t.title}
          </button>
        ))}
      </div>
    ),
}));

import { MAX_AUTO_LOAD_PAGES, ProjectTaskList } from './project-task-list.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Тесты вкладки «Задачи → Список» проекта с деревом подзадач (#1283, #1739). */
describe('ProjectTaskList', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
    h.isMobile = false;
    h.query = {
      pages: [{ items: [makeTask('t-1', 100, 'Задача проекта')] }],
      isLoading: false,
      isError: false,
      isPlaceholderData: false,
      hasNextPage: false,
      isFetchingNextPage: false,
    };
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('на мобильном рендерит MobileTaskListView в порядке дерева и открывает карточку', () => {
    h.isMobile = true;
    h.query.pages = [
      {
        items: [makeTask('child', 200, 'Подзадача', 'root'), makeTask('root', 100, 'Родитель')],
      },
    ];
    render(<ProjectTaskList projectId="pr-1" />);

    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Родитель', 'Подзадача']);

    fireEvent.click(buttons[1]!);
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'child' });
  });

  it('на десктопе строит дерево подзадач, сворачивает ветки с +N и открывает карточку', () => {
    h.query.pages = [
      {
        items: [
          makeTask('l2', 300, 'Глубокая подзадача', 'l1'),
          makeTask('l1', 200, 'Подзадача', 'root'),
          makeTask('root', 100, 'Родитель'),
        ],
      },
    ];
    render(<ProjectTaskList projectId="pr-1" />);

    // Таблица без чекбоксов выбора, строки идут в DFS-порядке дерева.
    expect(screen.getByRole('table', { name: ui.tasks.title })).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '100Родитель',
      '200Подзадача',
      '300Глубокая подзадача',
    ]);

    // Сворачивание корня прячет обоих потомков и показывает счётчик +2.
    fireEvent.click(screen.getAllByRole('button', { name: ui.tasks.collapseBranch })[0]!);
    expect(screen.queryByText('Подзадача')).toBeNull();
    expect(screen.queryByText('Глубокая подзадача')).toBeNull();
    expect(screen.getByText('+2')).toBeTruthy();

    // Разворачивание возвращает ветку; клик открывает карточку.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.expandBranch }));
    fireEvent.click(screen.getByText('Глубокая подзадача'));
    expect(h.openCard).toHaveBeenCalledWith({ kind: 'task', id: 'l2' }, expect.any(Object));
  });

  it('автодогружает страницы в фоне без скрытия таблицы, соединяя подзадачу со стр. 1 с родителем на стр. 2 (#1739)', async () => {
    h.query.pages = [{ items: [makeTask('child', 200, 'Подзадача', 'root')] }];
    h.query.hasNextPage = true;
    const { rerender } = render(<ProjectTaskList projectId="pr-1" />);

    // Таблица остаётся смонтированной (не мигает скелетоном), идёт фоновая догрузка.
    expect(screen.getByRole('table', { name: ui.tasks.title })).toBeTruthy();
    expect(screen.getByText('Подзадача')).toBeTruthy();
    expect(screen.getByText(ui.common.loading)).toBeTruthy();
    await waitFor(() => expect(h.fetchNextPage).toHaveBeenCalledTimes(1));

    // После прихода страницы 2 с родителем ветка собрана целиком.
    h.query.pages = [
      { items: [makeTask('child', 200, 'Подзадача', 'root')] },
      { items: [makeTask('root', 100, 'Родитель')] },
    ];
    h.query.hasNextPage = false;
    rerender(<ProjectTaskList projectId="pr-1" />);

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual(['100Родитель', '200Подзадача']);
  });

  it('останавливает автодогрузку при ошибке и показывает явный повтор на десктопе и мобильном (#1739)', () => {
    h.query.pages = [{ items: [makeTask('t-1', 100, 'Задача')] }];
    h.query.hasNextPage = true;
    h.query.isError = true;
    render(<ProjectTaskList projectId="pr-1" />);
    expect(h.fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByText('Задача')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(h.fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });

    cleanup();
    vi.clearAllMocks();
    h.isMobile = true;
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByText('Задача')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(h.fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });

    cleanup();
    vi.clearAllMocks();
    h.isMobile = false;
    h.query.isError = false;
    h.query.hasNextPage = true;
    h.query.pages = Array.from({ length: MAX_AUTO_LOAD_PAGES }, (_, i) => ({
      items: [makeTask(`t-${i}`, i + 1, `Задача ${i}`)],
    }));
    render(<ProjectTaskList projectId="pr-1" />);
    expect(h.fetchNextPage).not.toHaveBeenCalled();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('при ошибке первичной загрузки на десктопе показывает кнопку повтора (refetch)', () => {
    h.query.pages = [{ items: [] }];
    h.query.isError = true;
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(h.refetch).toHaveBeenCalledTimes(1);
  });

  it('при ошибке фонового refetch (hasNextPage=false, строки есть) показывает один баннер с refetch()', () => {
    h.query.pages = [{ items: [makeTask('t-1', 100, 'Уже загруженная задача')] }];
    h.query.hasNextPage = false;
    h.query.isError = true;
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByText('Уже загруженная задача')).toBeTruthy();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(h.refetch).toHaveBeenCalledTimes(1);
  });

  it('при partialError и пустом видимом списке (фильтр) не дублирует ошибку и кнопку повтора', () => {
    h.query.pages = [{ items: [makeTask('t-1', 100, 'Скрытая фильтром')] }];
    h.query.hasNextPage = true;
    h.query.isError = true;
    h.query.isFetchingNextPage = true;
    const { rerender } = render(<ProjectTaskList projectId="pr-1" />);
    // Пока повтор в полёте, кнопка отключена (без отмены летящего запроса).
    const retryBtn = screen.getByRole('button', { name: ui.common.retry });
    expect((retryBtn as HTMLButtonElement).disabled).toBe(true);
    h.query.isFetchingNextPage = false;
    rerender(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getAllByText(ui.common.loadError)).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: ui.common.retry })).toHaveLength(1);
  });

  it('при keepPreviousData другого проекта не мигает чужими задачами', () => {
    h.query.isPlaceholderData = true;
    h.query.pages = [{ items: [makeTask('old', 1, 'Чужая задача', null, 'pr-other')] }];
    render(<ProjectTaskList projectId="pr-new" />);
    expect(screen.queryByText('Чужая задача')).toBeNull();
  });

  it('сортировка по колонке сортирует сиблинги, сохраняя вложенность; serverSort блокирует клиентскую', () => {
    h.query.pages = [
      {
        items: [
          makeTask('r1', 1, 'Альфа'),
          makeTask('c2', 3, 'Бета-ребёнок', 'r1'),
          makeTask('c1', 2, 'Альфа-ребёнок', 'r1'),
          makeTask('r2', 4, 'Бета'),
        ],
      },
    ];
    const { rerender } = render(<ProjectTaskList projectId="pr-1" />);
    const titleHeader = screen.getByRole('columnheader', { name: 'Название' });
    fireEvent.keyDown(titleHeader, { key: 'Enter' });
    fireEvent.keyDown(titleHeader, { key: 'Enter' });

    let rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '4Бета',
      '1Альфа',
      '3Бета-ребёнок',
      '2Альфа-ребёнок',
    ]);

    rerender(
      <ProjectTaskList
        projectId="pr-1"
        extParams={{
          filter: [],
          sort: [{ field: 'number', dir: 'asc' }],
          totals: [],
        }}
      />,
    );
    rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '1Альфа',
      '3Бета-ребёнок',
      '2Альфа-ребёнок',
      '4Бета',
    ]);
  });

  it('пустой список показывает стандартную заглушку «Ничего не найдено»', () => {
    h.query.pages = [{ items: [] }];
    render(<ProjectTaskList projectId="pr-1" />);
    expect(screen.getByText(ui.filters.notFound)).toBeTruthy();
  });
});
