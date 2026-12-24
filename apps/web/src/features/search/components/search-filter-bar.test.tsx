// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  projectsAvailable: vi.fn(() => false),
  useProjectsList: vi.fn(() => ({ data: { items: [] } })),
}));

vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: mocks.projectsAvailable,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: mocks.useProjectsList,
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  focusComposerWhenFree: vi.fn(),
}));

import { useAuthStore } from '../../../shared/auth-store.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchFilterBar } from './search-filter-bar.js';

beforeEach(() => {
  mocks.projectsAvailable.mockReset();
  mocks.projectsAvailable.mockReturnValue(false);
  mocks.useProjectsList.mockReset();
  mocks.useProjectsList.mockReturnValue({ data: { items: [] } });
  useAuthStore.setState({ user: { id: 'u1', modules: ['projects'] } } as never);
  useSearchStore.setState({
    open: false,
    query: '',
    types: [],
    projectId: null,
    period: 'any',
    sort: 'relevance',
    semanticAvailable: true,
  });
});
afterEach(cleanup);

const facets = { task: 1, letter: 2, project: 4, kb_page: 3, file: 5 };

describe('двухрядная полоса фильтров поиска (#1259, #1829, #1833)', () => {
  it('показывает 8 круглых пилюль источников (включая Файлы) с фасетами, без truncate и без горизонтального скролла', () => {
    render(<SearchFilterBar facets={facets} />);
    const toolbar = screen.getByRole('toolbar', { name: ui.search.filters.panel });
    expect(toolbar.className).toContain('flex-col');
    expect(toolbar.className).not.toContain('overflow-x-auto');
    for (const type of [
      'task',
      'letter',
      'message',
      'project',
      'project_node',
      'file',
      'employee',
      'kb_page',
    ] as const) {
      const pill = screen.getByRole('checkbox', { name: new RegExp(ui.search.types[type]) });
      expect(pill).toBeTruthy();
      expect(pill.className).not.toContain('truncate');
    }
    const filePill = screen.getByRole('checkbox', { name: /Файлы/ });
    fireEvent.click(filePill);
    expect(useSearchStore.getState().types).toEqual(['file']);
    expect(filePill.getAttribute('aria-checked')).toBe('true');
  });

  it('поповер «Фильтры»: выбор проекта через живой поиск и выбор периода, сброс фильтров', () => {
    mocks.projectsAvailable.mockReturnValue(true);
    mocks.useProjectsList.mockReturnValue({
      data: {
        items: [
          { id: 'proj-1', code: 'П-01', name: 'Главный корпус фаза 1', color: 'blue' },
          { id: 'proj-2', code: 'П-02', name: 'Склад оборудования', color: 'green' },
        ],
      },
    } as never);
    render(<SearchFilterBar facets={facets} />);

    fireEvent.click(screen.getByTestId('search-filters-trigger'));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.search.filters.project) }));

    const searchInput = screen.getByPlaceholderText(ui.common.searchPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'Склад' } });
    fireEvent.click(screen.getByText(/Склад оборудования/));
    expect(useSearchStore.getState().projectId).toBe('proj-2');

    // Выбор периода в том же поповере.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.search.filters.period) }));
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.quarter }));
    expect(useSearchStore.getState().period).toBe('quarter');

    // Сброс фильтров очищает проект и период.
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.reset }));
    expect(useSearchStore.getState()).toMatchObject({ projectId: null, period: 'any' });
  });

  it('поповер «Сортировка» переключает порядок, а полоса разделена на два ряда без скрытого скролла', () => {
    render(<SearchFilterBar facets={facets} />);
    const toolbar = screen.getByRole('toolbar', { name: ui.search.filters.panel });
    expect(toolbar.hasAttribute('data-no-scrollbar')).toBe(false);
    expect(toolbar.className).toContain('flex-col');
    expect(toolbar.className).not.toContain('overflow-x-auto');

    const sourcesRow = toolbar.children[0] as HTMLElement;
    const actionsRow = toolbar.children[1] as HTMLElement;
    expect(sourcesRow.className).toContain('flex-wrap');
    expect(sourcesRow.querySelectorAll('[role="checkbox"]')).toHaveLength(8);
    expect(sourcesRow.querySelector('[data-testid="search-filters-trigger"]')).toBeNull();
    expect(actionsRow.className).toContain('flex');
    expect(actionsRow.querySelector('[data-testid="search-filters-trigger"]')).not.toBeNull();
    expect(actionsRow.querySelector('[data-testid="search-sort-trigger"]')).not.toBeNull();

    const trigger = screen.getByTestId('search-sort-trigger');
    expect(trigger.textContent).toBe(ui.search.filters.sort);

    fireEvent.click(trigger);
    const newestBtn = screen.getByRole('button', { name: ui.search.filters.newest });
    expect(newestBtn.className).toContain('cursor-pointer');
    fireEvent.click(newestBtn);
    expect(useSearchStore.getState().sort).toBe('newest');
    expect(screen.getByTestId('search-sort-trigger').textContent).toBe(ui.search.filters.newest);
  });

  it('ленивая загрузка проектов, учёт hasProjects в счётчике, wheel stopPropagation и возврат фокуса по Escape (#1264)', () => {
    mocks.projectsAvailable.mockReturnValue(true);
    mocks.useProjectsList.mockReturnValue({
      data: {
        items: [{ id: 'proj-1', code: 'П-01', name: 'Главный корпус', color: 'blue' }],
      },
    } as never);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    try {
      render(<SearchFilterBar facets={facets} />);

      // Пока поповер закрыт и проект не выбран, список проектов не загружается.
      expect(mocks.projectsAvailable).toHaveBeenCalledWith('search', ['projects']);
      expect(mocks.useProjectsList).toHaveBeenLastCalledWith({ enabled: false });

      fireEvent.click(screen.getByTestId('search-filters-trigger'));
      expect(mocks.useProjectsList).toHaveBeenLastCalledWith({ enabled: true });

      // Переход к шагу «Проект»: список изолирует wheel от родительского Dialog.
      fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.search.filters.project) }));
      const projectBtn = screen.getByText(/Главный корпус/);
      const scrollBox = projectBtn.closest('div.overflow-y-auto') as HTMLElement;
      expect(scrollBox).toBeTruthy();
      const wheelEvent = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
      const stopSpy = vi.spyOn(wheelEvent, 'stopPropagation');
      scrollBox.dispatchEvent(wheelEvent);
      expect(stopSpy).toHaveBeenCalled();

      // Escape на шаге «Проект» возвращает на корень и переводит фокус внутрь поповера (не в body).
      const searchInput = screen.getByPlaceholderText(ui.common.searchPlaceholder);
      fireEvent.keyDown(searchInput, { key: 'Escape' });
      const popoverContent = document.querySelector('[data-slot="popover-content"]');
      expect(
        screen.getByRole('button', { name: new RegExp(ui.search.filters.period) }),
      ).toBeTruthy();
      expect(popoverContent?.contains(document.activeElement)).toBe(true);

      // Выбор проекта, переход в «Период», выбор периода и «Сбросить фильтры» удерживают фокус в поповере (#1264).
      fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.search.filters.project) }));
      fireEvent.click(screen.getByText(/Главный корпус/));
      expect(popoverContent?.contains(document.activeElement)).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.search.filters.period) }));
      expect(popoverContent?.contains(document.activeElement)).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: ui.search.filters.week }));
      expect(popoverContent?.contains(document.activeElement)).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: ui.search.filters.reset }));
      expect(popoverContent?.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
    } finally {
      rafSpy.mockRestore();
    }

    // Если модуль projects недоступен, выбранный ранее projectId не попадает в activeCount.
    cleanup();
    mocks.projectsAvailable.mockReturnValue(false);
    useSearchStore.setState({ projectId: 'proj-1', period: 'any' });
    render(<SearchFilterBar facets={facets} />);
    expect(screen.getByTestId('search-filters-trigger').textContent).toBe(ui.search.filters.button);
  });
});
