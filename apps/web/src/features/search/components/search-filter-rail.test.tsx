// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  kbAvailable: vi.fn(),
  useKbSpacesList: vi.fn(),
}));

vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
}));
vi.mock('../../../shared/api/kb-spaces-list.js', () => ({
  kbAvailable: mocks.kbAvailable,
  useKbSpacesList: mocks.useKbSpacesList,
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  focusComposerWhenFree: vi.fn(),
}));

import { useSearchStore } from '../model/search-store.js';
import { SearchFilterRail } from './search-filter-rail.js';

beforeEach(() => {
  mocks.kbAvailable.mockReturnValue(true);
  mocks.useKbSpacesList.mockReturnValue({
    data: {
      items: [
        { id: 'space-1', name: 'Нормативы СНиП', kind: 'corporate' },
        { id: 'space-2', name: 'БЗ проекта Альфа', kind: 'project' },
      ],
    },
  });
  useSearchStore.setState({
    open: false,
    query: '',
    mode: 'instant',
    types: [],
    spaceIds: [],
    projectId: null,
    period: 'any',
    sort: 'relevance',
  });
});
afterEach(cleanup);

const facets = { task: 1, letter: 2, project: 4, kb_page: 3 };

describe('панель фильтров поиска «Где искать» (#952, #1253)', () => {
  it('показывает все 6 источников с чекбоксами и общий счётчик в «Все источники»', () => {
    render(<SearchFilterRail facets={facets} />);
    for (const type of ['task', 'letter', 'message', 'project', 'employee', 'kb_page'] as const) {
      expect(
        screen.getByRole('checkbox', { name: new RegExp(ui.search.types[type]) }),
      ).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: new RegExp(ui.search.filters.allTypes) }).textContent,
    ).toContain('10');
  });

  it('источник переключается чекбоксом, «Сбросить фильтры» очищает types и spaceIds', () => {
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

  it('выбор конкретных Баз знаний (spaceIds) под «Базой знаний» сужает выборку (#1253)', () => {
    render(<SearchFilterRail facets={facets} />);
    expect(screen.getByTestId('search-kb-spaces-list')).toBeTruthy();

    const normCb = screen.getByRole('checkbox', { name: /Нормативы СНиП/ });
    fireEvent.click(normCb);
    expect(useSearchStore.getState().spaceIds).toEqual(['space-1']);
    expect(normCb.getAttribute('aria-checked')).toBe('true');

    // Повторный клик снимает выбор базы знаний.
    fireEvent.click(normCb);
    expect(useSearchStore.getState().spaceIds).toEqual([]);
  });

  it('период (вкл. сегодня и квартал) и сортировка пишутся в стор', () => {
    render(<SearchFilterRail facets={facets} />);
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.day }));
    expect(useSearchStore.getState().period).toBe('day');
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.quarter }));
    fireEvent.click(screen.getByRole('button', { name: ui.search.filters.newest }));
    expect(useSearchStore.getState()).toMatchObject({ period: 'quarter', sort: 'newest' });
    expect(screen.getByRole('button', { name: ui.search.filters.reset })).toBeTruthy();
  });

  it('модуль проектов выключен — секции проекта нет', () => {
    render(<SearchFilterRail facets={facets} />);
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
