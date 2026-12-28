// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ErrorCode, ui } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CONV = '8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11';
const MESSAGE = '11111111-1111-4111-8111-111111111111';

const messageHit = {
  id: MESSAGE,
  type: 'message' as const,
  title: '',
  snippet: 'трубы \u0001стальные\u0002 для котельной',
  score: 0.8,
  match: 'exact' as const,
  reasons: ['body' as const],
  sourceCreatedAt: '2026-11-18T10:00:00.000Z',
  meta: {
    conversationId: CONV,
    conversationType: 'group' as const,
    conversationLabel: 'Сметчики',
    taskNumber: null,
    regNumber: null,
    messageId: MESSAGE,
    seq: 12,
    threadRootId: null,
    authorId: 'u-1',
    authorName: 'Петров Пётр',
    createdAt: '2026-11-18T10:00:00.000Z',
  },
};

const emptyPage = {
  items: [],
  nextCursor: null,
  total: 0,
  totalCapped: false,
  facets: { types: { message: 0 } },
  hint: null,
  tookMs: 1,
};

const searchState = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as unknown,
  isFetching: false,
  isPlaceholderData: false,
  isError: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
}));
const favoritesState = vi.hoisted(() => ({
  data: undefined as unknown,
  error: null as unknown,
  isFetching: false,
  isError: false,
}));

vi.mock('../api/search.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/search.js')>();
  return { ...actual, useSearchHits: vi.fn(() => searchState) };
});
vi.mock('./chat-queries.js', () => ({
  useConversationMessages: () => ({ data: { items: [] } }),
}));
vi.mock('./favorites-api.js', () => ({
  useFavoriteLabels: () => ({ data: { items: [] } }),
  useFavorites: vi.fn(() => favoritesState),
  useFavoriteIds: () => new Set([MESSAGE]),
}));

import { ApiError } from '../api-client.js';
import { useSearchHits } from '../api/search.js';
import { useFavorites } from './favorites-api.js';
import { ChatSearchPanel } from './chat-search-panel.js';

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  searchState.data = undefined;
  searchState.error = null;
  searchState.isFetching = false;
  searchState.isPlaceholderData = false;
  searchState.isError = false;
  searchState.hasNextPage = false;
  searchState.isFetchingNextPage = false;
  favoritesState.data = undefined;
  favoritesState.error = null;
  favoritesState.isFetching = false;
  favoritesState.isError = false;
});

/** Проверки честных подсказок и серверного поиска в «Избранном» (#1964). */
describe('ChatSearchPanel — подсказки и серверный поиск «Избранного» (#1964)', () => {
  it('показывает честную подсказку при hint="stopwords", hint="index_empty" и SEARCH_TIMEOUT', async () => {
    searchState.data = { pages: [{ ...emptyPage, hint: 'stopwords' }] };
    const view = render(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'так' } });
    expect(await screen.findByText(ui.search.hintStopwords)).toBeTruthy();

    searchState.data = { pages: [{ ...emptyPage, hint: 'index_empty' }] };
    view.rerender(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.search.hintIndexEmpty)).toBeTruthy();

    searchState.data = undefined;
    searchState.isError = true;
    searchState.error = new ApiError(ErrorCode.SEARCH_TIMEOUT, 'timeout', 504);
    view.rerender(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.search.timeoutTitle)).toBeTruthy();
    expect(screen.getByText(ui.search.timeoutHint)).toBeTruthy();
  });

  it('в режиме «Избранного» при вводе ≥ 2 символов запускает серверный поиск записей и закладок', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    render(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'сталь' } });
    await waitFor(() => {
      expect(
        vi
          .mocked(useSearchHits)
          .mock.calls.some(([req, opts]) => opts?.enabled && req.q === 'сталь'),
      ).toBe(true);
      expect(
        vi
          .mocked(useFavorites)
          .mock.calls.some(([filters, opts]) => opts?.enabled && filters?.q === 'сталь'),
      ).toBe(true);
    });
    expect(screen.getByText('Петров Пётр')).toBeTruthy();
  });
});
