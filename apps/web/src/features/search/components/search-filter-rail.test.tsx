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

import { useSearchStore } from '../model/search-store.js';
import { SearchFilterRail } from './search-filter-rail.js';

beforeEach(() => {
  mocks.projectsAvailable.mockReturnValue(false);
  mocks.useProjectsList.mockReturnValue({ data: { items: [] } });
  useSearchStore.setState({
    open: false,
    query: '',
    types: [],
    projectId: null,
    period: 'any',
    sort: 'relevance',
  });
});
afterEach(cleanup);

const facets = { task: 1, letter: 2, project: 4, kb_page: 3 };

describe('панель фильтров поиска «Где искать» (#952, #1253, #1259)', () => {
  it('показывает все 6 источников с чекбоксами, общий счётчик и без вложенного списка БЗ', () => {
    render(<SearchFilterRail facets={facets} />);
    for (const type of ['task', 'letter', 'message', 'project', 'employee', 'kb_page'] as const) {
      expect(
        screen.getByRole('checkbox', { name: new RegExp(ui.search.types[type]) }),
      ).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: new RegExp(ui.search.filters.allTypes) }).textContent,
    ).toContain('10');
    expect(screen.queryByTestId('search-kb-spaces-list')).toBeNull();
  });

  it('источник переключается чекбоксом, «Сбросить фильтры» очищает types', () => {
    render(<SearchFilterRail facets={facets} />);
    expect(screen.queryByRole('button', { name: ui.search.filters.reset })).toBeNull();

    const taskCb = screen.getByRole('checkbox', { name: /Задачи/ });
    fireEvent.click(taskCb);
    expect(useSearchStore.getState().types).toEqual(['task']);
    expect(taskCb.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.reset }));
    expect(useSearchStore.getState().types).toEqual([]);
    expect(screen.queryByRole('button', { name: ui.search.filters.reset })).toBeNull();
  });

  it('период (вкл. сегодня и квартал) и одноколоночная сортировка пишутся в стор без truncate', () => {
    render(<SearchFilterRail facets={facets} />);
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.day }));
    expect(useSearchStore.getState().period).toBe('day');
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.quarter }));
    const newestBtn = screen.getByRole('button', { name: ui.search.filters.newest });
    const relevanceBtn = screen.getByRole('button', { name: ui.search.filters.relevance });
    expect(newestBtn.className).not.toContain('truncate');
    expect(relevanceBtn.className).not.toContain('truncate');
    fireEvent.click(newestBtn);
    expect(useSearchStore.getState()).toMatchObject({ period: 'quarter', sort: 'newest' });
    expect(screen.getByRole('button', { name: ui.search.filters.reset })).toBeTruthy();
  });

  it('выбор проекта использует канонический ProjectPicker с поиском и заглушкой «Любой проект» (#1259)', () => {
    mocks.projectsAvailable.mockReturnValue(true);
    mocks.useProjectsList.mockReturnValue({
      data: {
        items: [
          { id: 'proj-1', code: 'П-01', name: 'Главный корпус фаза 1', color: 'blue' },
          { id: 'proj-2', code: 'П-02', name: 'Склад оборудования', color: 'green' },
        ],
      },
    } as never);
    render(<SearchFilterRail facets={facets} />);

    const trigger = screen.getByRole('button', { name: ui.search.filters.project });
    expect(trigger.textContent).toContain(ui.search.filters.anyProject);
    fireEvent.click(trigger);

    // Поповер ProjectPicker содержит живой поиск и не показывает «Создать проект» в фильтре.
    const searchInput = screen.getByPlaceholderText(ui.common.searchPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'Склад' } });
    expect(screen.queryByText(ui.projects.createProject)).toBeNull();
    fireEvent.click(screen.getByText(/Склад оборудования/));
    expect(useSearchStore.getState().projectId).toBe('proj-2');
  });

  it('модуль проектов выключен — секции проекта нет', () => {
    render(<SearchFilterRail facets={facets} />);
    expect(screen.queryByRole('button', { name: ui.search.filters.project })).toBeNull();
  });
});
