// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  focusComposerWhenFree: vi.fn(),
}));

import { useSearchStore } from '../model/search-store.js';
import { SearchFilterRail } from './search-filter-rail.js';

beforeEach(() => {
  useSearchStore.setState({
    open: false,
    query: '',
    mode: 'instant',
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
    // Запрет обрезки подписей UI-контролов (#1258/#1259).
    expect(newestBtn.className).not.toContain('truncate');
    expect(relevanceBtn.className).not.toContain('truncate');
    fireEvent.click(newestBtn);
    expect(useSearchStore.getState()).toMatchObject({ period: 'quarter', sort: 'newest' });
    expect(screen.getByRole('button', { name: ui.search.filters.reset })).toBeTruthy();
  });

  it('модуль проектов выключен — секции проекта нет', () => {
    render(<SearchFilterRail facets={facets} />);
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
