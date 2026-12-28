// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ui, type Paginated, type TaskListItem } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskList } from './task-list.js';

/**
 * A6-4 (#632): строки дерева задач перерисовывались все на любое изменение
 * (выбор строки, ховер, подвод курсора к краю). Строка вынесена и
 * мемоизирована; счётчик рендеров — вызовы построителя меню строки
 * (`makeCardRowMenuItems` зовётся ровно один раз на рендер строки).
 */

const menuCalls = vi.hoisted(() => new Map<string, number>());

vi.mock('../../../shared/views/card-row-menu.js', () => ({
  makeCardRowMenuItems: (ref: { id: string }) => {
    menuCalls.set(ref.id, (menuCalls.get(ref.id) ?? 0) + 1);
    return [];
  },
}));

const TYPE = {
  id: '20000000-0000-4000-8000-000000000900',
  code: 'task',
  name: 'Задача',
  category: 'task',
  icon: 'square-check',
  color: 'info',
} as const;

const STAGE = {
  id: '20000000-0000-4000-8000-000000000001',
  name: 'Новые',
  order: 0,
  systemState: 'backlog',
  color: 'neutral',
  outcome: null,
} as const;

const USER = { id: 'u1', displayName: 'Тест Тест', avatarUrl: null };

function task(id: string, title: string): TaskListItem {
  return {
    id,
    number: 100,
    title,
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
  } as TaskListItem;
}

const TASKS = [
  task('30000000-0000-4000-8000-00000000000a', 'Первая'),
  task('30000000-0000-4000-8000-00000000000b', 'Вторая'),
  task('30000000-0000-4000-8000-00000000000c', 'Третья'),
];

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<TaskList />, { wrapper });
}

beforeEach(() => {
  menuCalls.clear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      // Атрибутные колонки (#632): реестр пуст — строки только системные.
      if (url.includes('/custom-fields/definitions')) return jsonResponse([]);
      // Каталог стадий (островок массовых действий).
      if (url.includes('/tasks/stages')) return jsonResponse([STAGE]);
      // Поиск сотрудников (островок массовых действий, пикеры) — пусто.
      if (url.includes('/directory/users')) return jsonResponse({ items: [], nextCursor: null });
      const page: Paginated<TaskListItem> = { items: TASKS, nextCursor: null };
      return jsonResponse(page);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TaskList: мемоизация строк (A6-4)', () => {
  it('выбор строки перерисовывает только её', async () => {
    renderList();
    await waitFor(() => expect(screen.getByText('Вторая')).toBeTruthy());
    expect(menuCalls.size).toBe(3);
    const before = new Map(menuCalls);

    // Чекбоксы: [0] — «выбрать все» в шапке, далее по строкам.
    fireEvent.click(screen.getAllByRole('checkbox')[2]!);

    const second = TASKS[1]!.id;
    expect(menuCalls.get(second)).toBe((before.get(second) ?? 0) + 1);
    expect(menuCalls.get(TASKS[0]!.id)).toBe(before.get(TASKS[0]!.id));
    expect(menuCalls.get(TASKS[2]!.id)).toBe(before.get(TASKS[2]!.id));
    expect(screen.getAllByRole('checkbox')[2]!.getAttribute('aria-checked')).toBe('true');
  });
});

describe('TaskList: клавиши ведущей ячейки (#843)', () => {
  it('Esc из ведущей ячейки всплывает до карточки, Enter/Space — нет', async () => {
    const onKeyDown = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <div onKeyDown={onKeyDown}>
        <TaskList />
      </div>,
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(screen.getByText('Вторая')).toBeTruthy());

    const checkbox = screen.getAllByRole('checkbox')[1]!;
    fireEvent.keyDown(checkbox, { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(checkbox, { key: 'Enter' });
    fireEvent.keyDown(checkbox, { key: ' ' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe('TaskList: мобильное состояние ошибки и пустого списка (#1970)', () => {
  /** Включает мобильный вьюпорт через `window.matchMedia` для проверки ветки `MobileTaskCardList`. */
  function enableMobileViewport() {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      media: '(max-width: 767.98px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));
  }

  it('показывает экран ошибки с кнопкой «Повторить» на мобильном при сбое загрузки', async () => {
    enableMobileViewport();
    let tasksCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/custom-fields/definitions')) return jsonResponse([]);
        if (url.includes('/tasks/stages')) return jsonResponse([STAGE]);
        if (url.includes('/directory/users')) return jsonResponse({ items: [], nextCursor: null });
        tasksCalls += 1;
        if (tasksCalls === 1) return new Response('Server error', { status: 500 });
        return jsonResponse({ items: TASKS, nextCursor: null } satisfies Paginated<TaskListItem>);
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<TaskList />, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => expect(screen.getByText(ui.common.loadError)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    await waitFor(() => expect(screen.getByText('Вторая')).toBeTruthy());
  });

  it('показывает онбординг на мобильном при пустом списке и дефолтном closedSlice: "14"', async () => {
    enableMobileViewport();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/custom-fields/definitions')) return jsonResponse([]);
        if (url.includes('/tasks/stages')) return jsonResponse([STAGE]);
        if (url.includes('/directory/users')) return jsonResponse({ items: [], nextCursor: null });
        return jsonResponse({ items: [], nextCursor: null } satisfies Paginated<TaskListItem>);
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <TaskList
        hasActiveFilters={false}
        onCreate={vi.fn()}
        filter={{ defs: [], state: { closedSlice: '14' }, query: '' }}
      />,
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    await waitFor(() => expect(screen.getByText(ui.tasks.boardEmptyTitle)).toBeTruthy());
    expect(screen.queryByText(ui.filters.notFound)).toBeNull();
  });
});
