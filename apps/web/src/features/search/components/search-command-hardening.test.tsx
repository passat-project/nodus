// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openHit: vi.fn(),
  pushRecent: vi.fn(),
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
  registerComposer: vi.fn(),
  unregisterComposer: vi.fn(),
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

import { useAuthStore } from '../../../shared/auth-store.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchCommand } from './search-command.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

const hitA = {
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

const hitB = {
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

/** Фабрика состояния `useSearchResults` для юнит-проверок закалки окна поиска. */
const makeResults = (overrides: Record<string, unknown> = {}) => ({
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
  mocks.useSearchResults.mockReturnValue(makeResults());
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

/**
 * Тесты закалки `SearchCommand` (#1264): защита Enter и пагинации на `placeholderData`,
 * `smartLoading` при смене фильтра внутри Умного поиска, `refetch` при откате/ошибке,
 * стабильный текст `SearchEmptyState`, корректный ARIA и кеш `semanticAvailable`.
 */
describe('SearchCommand — закалка поведения и доступности (#1264)', () => {
  it('Enter заблокирован на placeholderData, hasNextPage скрыт на placeholderData, а isFetchingNextPage показывает спиннер', () => {
    mocks.searchHits.mockReturnValue([hitA, hitB]);
    mocks.useSearchResults.mockReturnValue(
      makeResults({ isPlaceholderData: true, hasNextPage: true, isFetchingNextPage: false }),
    );
    const { rerender } = render(<SearchCommand />);
    const input = screen.getByPlaceholderText(ui.search.placeholder);
    fireEvent.change(input, { target: { value: 'админ' } });

    expect(screen.queryByRole('button', { name: ui.search.showMore })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openHit).not.toHaveBeenCalled();

    mocks.useSearchResults.mockReturnValue(
      makeResults({ isPlaceholderData: false, hasNextPage: true, isFetchingNextPage: true }),
    );
    rerender(<SearchCommand />);
    const showMore = screen.getByRole('button', { name: ui.search.showMore });
    expect(showMore.hasAttribute('disabled')).toBe(true);
    expect(showMore.querySelector('.animate-spin')).not.toBeNull();
  });

  it('smartLoading при смене фильтра в semantic, повторный клик вызывает refetch при откате/ошибке, текст пустого экрана не прыгает < 300 мс', () => {
    vi.useFakeTimers();
    const refetch = vi.fn();
    mocks.searchHits.mockReturnValue([]);
    mocks.searchMeta.mockReturnValue({
      mode: 'semantic',
      semanticAvailable: true,
      degradedToInstant: false,
      total: 0,
      totalCapped: false,
      tookMs: 50,
    });
    mocks.useSearchResults.mockReturnValue(
      makeResults({ data: { pages: [] }, isFetching: true, isPlaceholderData: true, refetch }),
    );
    const view = render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'ширина' },
    });
    fireEvent.click(screen.getByTestId('search-smart-button'));

    expect(screen.getByTestId('search-empty-state').textContent).toContain(
      ui.search.emptyInstantHint,
    );
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByTestId('search-semantic-skeleton')).toBeTruthy();
    view.unmount();

    // Повторный запуск умного поиска после деградации вызывает refetch().
    mocks.searchHits.mockReturnValue([hitA]);
    mocks.searchMeta.mockReturnValue({
      mode: 'instant',
      semanticAvailable: true,
      degradedToInstant: true,
      total: 1,
      totalCapped: false,
      tookMs: 30,
    });
    mocks.useSearchResults.mockReturnValue(makeResults({ refetch }));
    render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'ширина' },
    });
    fireEvent.click(screen.getByTestId('search-smart-button'));
    expect(refetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('search-smart-button'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('ARIA listbox/aria-expanded, scrollIntoView только по стрелкам, сброс activeIndex при фильтре, ring-0 и стабильный semanticAvailable', () => {
    const scrollSpy = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      mocks.searchHits.mockReturnValue([hitA, hitB]);
      mocks.searchMeta.mockReturnValue({
        mode: 'instant',
        semanticAvailable: false,
        degradedToInstant: false,
        total: 2,
        totalCapped: false,
        tookMs: 10,
      });
      render(<SearchCommand />);

      const dialogContent = document.querySelector('[data-slot="dialog-content"]');
      expect(dialogContent?.className).toContain('ring-0');
      expect(dialogContent?.className).toContain('min-h-[min(460px,calc(100dvh-2rem))]');

      const input = screen.getByPlaceholderText(ui.search.placeholder);
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(input.getAttribute('aria-expanded')).toBe('false');

      fireEvent.change(input, { target: { value: 'админ' } });
      expect(screen.getByRole('listbox')).toBeTruthy();
      expect(input.getAttribute('aria-expanded')).toBe('true');

      // Наведение мышью подсвечивает строку, но НЕ вызывает scrollIntoView.
      const secondOption = screen.getAllByRole('option')[1]!;
      fireEvent.mouseEnter(secondOption);
      expect(secondOption.getAttribute('aria-selected')).toBe('true');
      expect(scrollSpy).not.toHaveBeenCalled();

      // Смена фильтра сбрасывает activeIndex обратно к первой строке.
      act(() => {
        useSearchStore.getState().toggleType('employee');
      });
      expect(screen.getAllByRole('option')[0]?.getAttribute('aria-selected')).toBe('true');

      // Навигация стрелками вызывает scrollIntoView.
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

      // semanticAvailable=false закеширован в сторе и не мигает после очистки поля.
      fireEvent.click(screen.getByRole('button', { name: ui.search.clear }));
      expect(screen.getByTestId('search-smart-button').hasAttribute('disabled')).toBe(true);
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });
});
