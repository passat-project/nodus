// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@nodus/contracts';
import { SEARCH_LIMITS, ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openHit: vi.fn(),
  pushRecent: vi.fn(),
  registerComposer: vi.fn(),
  unregisterComposer: vi.fn(),
  useSearchResults: vi.fn(),
  searchHits: vi.fn(),
  searchFacets: vi.fn(),
  searchHint: vi.fn(),
  searchMeta: vi.fn(),
}));

vi.mock('../api/search-api.js', () => ({
  useSearchResults: mocks.useSearchResults,
  searchHits: mocks.searchHits,
  searchFacets: mocks.searchFacets,
  searchHint: mocks.searchHint,
  searchMeta: mocks.searchMeta,
}));
vi.mock('../lib/open-result.js', () => ({ useOpenSearchHit: () => mocks.openHit }));
vi.mock('../model/use-recent-searches.js', () => ({
  useRecentSearches: () => ({ items: [], push: mocks.pushRecent, clear: vi.fn() }),
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  registerComposer: mocks.registerComposer,
  unregisterComposer: mocks.unregisterComposer,
}));
vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
}));
vi.mock('../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: (value: string) => value,
}));

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchCommand } from './search-command.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

const employeeHit = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'employee',
  title: 'Администратор портала',
  snippet: 'Руководитель проектного офиса',
  score: 0.9,
  relevanceScore: 0.95,
  matchSource: 'title',
  match: 'exact',
  reasons: ['title'],
  sourceCreatedAt: '2026-11-10T09:00:00.000Z',
  meta: { positionName: 'Директор', departmentName: 'Офис', email: null },
} as unknown as SearchHit;

const kbHit = {
  id: '22222222-2222-4222-8222-222222222222',
  type: 'kb_page',
  title: 'Пожарная безопасность',
  snippet: 'Ширина эвакуационного выхода 1,2 м',
  score: 0.72,
  relevanceScore: 0.78,
  matchSource: 'kb_section',
  matchMeta: { headingSlug: 'evakuatsiya', headingTitle: 'Эвакуация' },
  match: 'exact',
  reasons: ['body'],
  sourceCreatedAt: '2026-11-12T09:00:00.000Z',
  meta: {
    spaceId: '33333333-3333-4333-8333-333333333333',
    spaceName: 'Нормы',
    spaceKind: 'corporate',
    projectId: null,
    pathLabel: 'СНиП',
  },
} as unknown as SearchHit;

const results = (overrides: Record<string, unknown> = {}) => ({
  data: undefined,
  isFetching: false,
  isPlaceholderData: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  hasNextPage: false,
  isFetchingNextPage: false,
  ...overrides,
});

beforeEach(() => {
  mocks.openHit.mockReset();
  mocks.pushRecent.mockReset();
  mocks.registerComposer.mockReset();
  mocks.unregisterComposer.mockReset();
  mocks.searchHits.mockReturnValue([]);
  mocks.searchFacets.mockReturnValue({});
  mocks.searchHint.mockReturnValue(null);
  mocks.searchMeta.mockReturnValue({
    mode: 'instant',
    semanticAvailable: true,
    degradedToInstant: false,
    total: 0,
    totalCapped: false,
    tookMs: 12,
  });
  mocks.useSearchResults.mockReturnValue(results());
  useAuthStore.setState({ user: { id: 'user-1' } } as never);
  useSearchStore.setState({
    open: true,
    query: '',
    types: [],
    projectId: null,
    period: 'any',
    sort: 'relevance',
    semanticAvailable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('окно поиска Ctrl+K (#952, #1253, #1259)', () => {
  it('пустое поле: кнопка «Умный поиск» всегда primary (иконка слева, без cursor-not-allowed и kbd), при пустом поле не включает semantic', () => {
    render(<SearchCommand />);
    expect(document.querySelector('[data-slot="command"]')).not.toBeNull();
    expect(screen.getByText(ui.search.startHint)).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: ui.search.filters.panel })).toBeTruthy();
    expect(screen.queryByTestId('search-preview-pane')).toBeNull();
    expect(screen.queryByRole('button', { name: ui.search.clear })).toBeNull();

    const smartBtn = screen.getByTestId('search-smart-button');
    expect(smartBtn.textContent).toBe(ui.search.mode.semantic);
    expect(smartBtn.hasAttribute('disabled')).toBe(false);
    expect(smartBtn.className).not.toContain('cursor-not-allowed');
    expect(smartBtn.querySelector('kbd')).toBeNull();
    // Клик на пустом поле не запускает semantic.
    fireEvent.click(smartBtn);
    expect(document.querySelector('[data-smart-active="true"]')).toBeNull();
    expect(mocks.registerComposer).toHaveBeenCalledWith(
      'search:portal',
      expect.any(HTMLInputElement),
    );
  });

  it('выдача: клик открывает, стрелки ↓/Enter навигируют, в instant коэффициенты скрыты', () => {
    mocks.searchHits.mockReturnValue([employeeHit, kbHit]);
    render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'админ' } });

    expect(screen.queryByText('0.95')).toBeNull();
    expect(screen.getByTestId('search-smart-button').hasAttribute('disabled')).toBe(false);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openHit).toHaveBeenCalledWith(kbHit);
    expect(mocks.pushRecent).toHaveBeenCalledWith('админ');
  });

  it('кнопка «Умный поиск» и Ctrl+Enter запускают семантический поиск; правка текста возвращает обычный поиск; справа только коэффициент', () => {
    mocks.searchHits.mockReturnValue([employeeHit, kbHit]);
    mocks.searchMeta.mockReturnValue({
      mode: 'semantic',
      semanticAvailable: true,
      degradedToInstant: false,
      total: 2,
      totalCapped: false,
      tookMs: 320,
    });
    render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'эвакуация' } });

    fireEvent.click(screen.getByTestId('search-smart-button'));
    expect(mocks.useSearchResults).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'эвакуация', mode: 'semantic' }),
      expect.objectContaining({ enabled: true }),
    );
    expect(document.querySelector('[data-smart-active="true"]')).not.toBeNull();
    const scoreBadge = screen.getByText('0.78');
    expect(scoreBadge).toBeTruthy();
    // Правее коэффициента в умном поиске ничего нет (никаких дат справа от коэффициента).
    expect(scoreBadge.nextElementSibling).toBeNull();

    // Любое изменение текста возвращает обычный быстрый поиск.
    fireEvent.change(input, { target: { value: 'эвакуация выход' } });
    expect(mocks.useSearchResults).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'эвакуация выход', mode: 'instant' }),
      expect.objectContaining({ enabled: true }),
    );
    expect(screen.queryByText('0.95')).toBeNull();

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(mocks.useSearchResults).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'эвакуация выход', mode: 'semantic' }),
      expect.objectContaining({ enabled: true }),
    );
  });

  it('0 результатов в instant: НЕ переключается сам на умный поиск и показывает спокойную подсказку (#1259)', () => {
    vi.useFakeTimers();
    render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    expect(input.getAttribute('maxlength')).toBe(String(SEARCH_LIMITS.queryMax));
    fireEvent.change(input, { target: { value: 'расторжение договора' } });

    const empty = screen.getByTestId('search-empty-state');
    expect(empty.textContent).toContain(ui.search.emptyInstantHint);

    // Даже после длинной паузы умный поиск сам не включается.
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(mocks.useSearchResults).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'расторжение договора', mode: 'instant' }),
      expect.objectContaining({ enabled: true }),
    );
  });

  it('при продолжении ввода поверх 0 результатов (keepPreviousData) «Ничего не найдено» не исчезает и лупа не дёргается на спиннер < 300 мс', () => {
    vi.useFakeTimers();
    mocks.useSearchResults.mockReturnValue(results({ data: { pages: [] }, isFetching: true }));
    render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'абвгд' } });

    // Пустое состояние держится стабильно (не пропадает во время isFetching) и спиннера нет до 300 мс.
    expect(screen.getByTestId('search-empty-state')).toBeTruthy();
    expect(document.querySelector('.animate-spin')).toBeNull();
  });

  it('скелетон умного поиска не мигает при ответе < 300 мс и появляется после 300 мс, плашка отката работает', () => {
    vi.useFakeTimers();
    mocks.useSearchResults.mockReturnValue(results({ isFetching: true }));
    mocks.searchMeta.mockReturnValue({
      mode: 'instant',
      semanticAvailable: true,
      degradedToInstant: false,
      total: 0,
      totalCapped: false,
      tookMs: 0,
    });
    const loadingView = render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'ширина' } });
    fireEvent.click(screen.getByTestId('search-smart-button'));

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId('search-semantic-skeleton')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('search-semantic-skeleton')).toBeTruthy();
    loadingView.unmount();

    mocks.useSearchResults.mockReturnValue(results({ isFetching: false }));
    mocks.searchMeta.mockReturnValue({
      mode: 'instant',
      semanticAvailable: true,
      degradedToInstant: true,
      total: 1,
      totalCapped: false,
      tookMs: 45,
    });
    mocks.searchHits.mockReturnValue([employeeHit]);
    render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'ширина' },
    });
    fireEvent.click(screen.getByTestId('search-smart-button'));
    expect(screen.getByTestId('search-degraded-banner').textContent).toContain(
      ui.search.mode.degradedBanner,
    );
  });

  it('ошибка, таймаут, sort=newest без Top Hit, «Показать ещё» и раздельные крестики очистки/закрытия', () => {
    mocks.searchHits.mockReturnValue([employeeHit]);
    mocks.useSearchResults.mockReturnValue(results({ isError: true, error: new Error('boom') }));
    const { unmount } = render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'админ' },
    });
    expect(screen.getByText(ui.search.errorTitle)).toBeTruthy();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    unmount();

    useSearchStore.setState({ sort: 'newest', query: 'админ' });
    mocks.useSearchResults.mockReturnValue(results());
    const newestView = render(<SearchCommand />);
    expect(screen.queryByText(ui.search.topHit)).toBeNull();
    newestView.unmount();
    useSearchStore.setState({ sort: 'relevance', query: '' });

    mocks.useSearchResults.mockReturnValue(
      results({ isError: true, error: new ApiError('SEARCH_TIMEOUT', 'timeout', 504) }),
    );
    const second = render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'админ' },
    });
    expect(screen.getByText(ui.search.timeoutTitle)).toBeTruthy();
    second.unmount();

    const fetchNextPage = vi.fn();
    mocks.searchHits.mockReturnValue([employeeHit]);
    mocks.useSearchResults.mockReturnValue(results({ hasNextPage: true, fetchNextPage }));
    render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'админ' } });
    fireEvent.click(screen.getByRole('button', { name: ui.search.showMore }));
    expect(fetchNextPage).toHaveBeenCalled();

    // Круглый крестик очистки сбрасывает строку, не закрывая окно, и возвращает фокус в поле.
    fireEvent.click(screen.getByRole('button', { name: ui.search.clear }));
    expect(useSearchStore.getState().query).toBe('');
    expect(useSearchStore.getState().open).toBe(true);
    expect(document.activeElement).toBe(input);
  });
});
