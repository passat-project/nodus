// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
vi.mock('../../../shared/api/projects-available.js', () => ({ projectsAvailable: () => false }));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
}));
vi.mock('../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: (v: string) => v,
}));

import { useSearchStore } from '../model/search-store.js';
import { SearchCommand } from './search-command.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

const hit = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'employee',
  title: 'Александр Пузиков',
  snippet: 'a.puzikov@passatproekt.by',
  score: 0.9,
  match: 'exact',
  reasons: ['title'],
  sourceCreatedAt: '2026-11-10T09:00:00.000Z',
  meta: { positionName: 'Инженер', departmentName: 'ГИП', email: 'a.puzikov@passatproekt.by' },
} as unknown as SearchHit;

beforeEach(() => {
  mocks.openHit.mockReset();
  mocks.pushRecent.mockReset();
  mocks.searchHits.mockReturnValue([hit]);
  mocks.searchFacets.mockReturnValue({ employee: 1 });
  mocks.searchHint.mockReturnValue(null);
  mocks.searchMeta.mockReturnValue({
    mode: 'instant',
    semanticAvailable: true,
    degradedToInstant: false,
    correctedQuery: 'a.puz',
    total: 1,
    totalCapped: false,
    tookMs: 9,
  });
  mocks.useSearchResults.mockReturnValue({
    data: { pages: [] },
    isFetching: false,
    isPlaceholderData: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
  });
  useSearchStore.setState({
    open: true,
    query: '',
    types: [],
    projectId: null,
    period: 'any',
    sort: 'relevance',
  });
});

afterEach(cleanup);

describe('SearchCommand — баннер автосмены раскладки (#1807)', () => {
  it('показывает «Показаны результаты для «a.puz»» и сохраняет исправленный запрос в недавние', () => {
    render(<SearchCommand />);
    fireEvent.change(screen.getByPlaceholderText(ui.search.placeholder), {
      target: { value: 'фюзгя' },
    });

    const banner = screen.getByTestId('search-layout-banner');
    expect(banner.textContent).toContain(ui.search.layoutSwitchedPrefix);
    expect(banner.textContent).toContain('«a.puz»');

    fireEvent.click(screen.getByRole('option'));
    expect(mocks.pushRecent).toHaveBeenCalledWith('a.puz');
  });
});
