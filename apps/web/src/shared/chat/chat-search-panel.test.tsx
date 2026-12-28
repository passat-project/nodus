// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SEARCH_LIMITS, ui } from '@nodus/contracts';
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

import { useSearchHits } from '../api/search.js';
import { useJumpStore } from './jump-store.js';
import { ChatSearchPanel } from './chat-search-panel.js';

afterEach(cleanup);

function mount(isFavorites = false) {
  return render(
    <ChatSearchPanel
      conversationId={CONV}
      isFavorites={isFavorites}
      active
      overFiles={false}
      onBack={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

function searchWith(text: string) {
  const input = screen.getByRole('textbox');
  expect(input.getAttribute('maxlength')).toBe(String(SEARCH_LIMITS.queryMax));
  fireEvent.change(input, { target: { value: text } });
  return input;
}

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

/**
 * Поиск в открытом чате (#956): панель ищет ПО ВСЕМ сообщениям беседы через
 * `/search` + `conversationId`, а не только по «Избранному». «Избранное»
 * (беседа с собой) сохраняет прежний режим записей и закладок.
 */
describe('ChatSearchPanel — поиск сообщений беседы (#956)', () => {
  it('между вводом и debounce показывает «Ищем сообщения…», не «Ничего не найдено»', () => {
    mount();

    searchWith('смета');

    expect(screen.getByText(ui.chat.searchLoading)).not.toBeNull();
    expect(screen.queryByText(ui.chat.searchNoResults)).toBeNull();
  });

  it('шлёт серверный запрос по беседе и показывает сниппет с подсветкой', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    mount();

    searchWith('смета');

    // Debounce 250 мс: запрос уходит с введённым запросом, не на каждый символ.
    await waitFor(() => {
      expect(vi.mocked(useSearchHits).mock.calls.at(-1)?.[0]).toMatchObject({
        q: 'смета',
      });
    });
    const request = vi.mocked(useSearchHits).mock.calls.at(-1)?.[0];
    expect(request).toMatchObject({
      q: 'смета',
      types: ['message'],
      conversationId: CONV,
      sort: 'newest',
    });
    expect(screen.getByText('Петров Пётр')).toBeTruthy();
    expect(screen.getByText('стальные').tagName).toBe('MARK');
  });

  it('клик по находке — прыжок к сообщению с подсветкой', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    mount();
    const request = vi.spyOn(useJumpStore.getState(), 'request');

    searchWith('смета');
    const row = await screen.findByText('Петров Пётр');
    fireEvent.click(row);

    expect(request).toHaveBeenCalledWith(CONV, MESSAGE, null);
  });

  it('один символ — подсказка про минимум, а не пустая выдача', async () => {
    mount();
    searchWith('с');
    expect(screen.getByText('Введите минимум 2 символа')).toBeTruthy();
  });

  it('«Показать ещё» листает выдачу курсором', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    searchState.hasNextPage = true;
    mount();

    searchWith('смета');
    const more = await screen.findByRole('button', { name: 'Показать ещё' });
    fireEvent.click(more);

    expect(searchState.fetchNextPage).toHaveBeenCalled();
  });

  it('«Избранное» ищет записи и закладки, не сообщения', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    mount(true);
    // В режиме «Избранного» серверный поиск сообщений выключен.
    expect(vi.mocked(useSearchHits).mock.calls.every(([, opts]) => !opts?.enabled)).toBe(true);
  });

  it('«Показать ещё» скрыта на пустом поле, до дебаунса, при ошибке и при isPlaceholderData (#1264)', async () => {
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    searchState.hasNextPage = true;
    const { rerender } = mount();

    // На пустом поле кнопки нет даже при hasNextPage=true (предотвращает 400 VALIDATION_FAILED).
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();

    searchWith('смета');
    // Пока дебаунс не догнал needle, кнопка догрузки не показывается поверх несоответствующего запроса.
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Показать ещё' })).toBeTruthy();

    // При isPlaceholderData кнопка догрузки скрывается.
    searchState.isPlaceholderData = true;
    rerender(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();

    // При isError кнопка догрузки тоже скрывается.
    searchState.isPlaceholderData = false;
    searchState.isError = true;
    rerender(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
  });

  it('Escape на непустом поле очищает ввод, а на пустом закрывает панель или возвращает назад (#1264)', () => {
    const onClose = vi.fn();
    const onBack = vi.fn();
    const { rerender } = render(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={onBack}
        onClose={onClose}
      />,
    );
    const input = searchWith('смета');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect((input as HTMLInputElement).value).toBe('');
    expect(onClose).not.toHaveBeenCalled();

    // Повторный Escape на пустом поле закрывает панель поиска.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Поверх панели вложений (overFiles=true) Escape на пустом поле вызывает onBack.
    rerender(
      <ChatSearchPanel
        conversationId={CONV}
        isFavorites={false}
        active
        overFiles
        onBack={onBack}
        onClose={onClose}
      />,
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('быстрая очистка × и ввод нового текста < 250 мс не возвращают старый debounced-запрос (#1264)', () => {
    vi.useFakeTimers();
    try {
      mount();
      searchWith('смета');
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(vi.mocked(useSearchHits).mock.calls.at(-1)).toEqual([
        expect.objectContaining({ q: 'смета', conversationId: CONV }),
        { enabled: true },
      ]);

      vi.mocked(useSearchHits).mockClear();
      fireEvent.click(screen.getByRole('button', { name: ui.chat.searchClear }));
      act(() => {
        vi.advanceTimersByTime(50);
      });
      searchWith('труба');
      // Старый запрос «смета» не должен всплывать до истечения дебаунса «труба».
      const leakedOld = vi
        .mocked(useSearchHits)
        .mock.calls.some(([req, opts]) => opts?.enabled && req.q === 'смета');
      expect(leakedOld).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('смена беседы синхронно сбрасывает запрос и не шлёт старый текст в новую беседу (#1264)', async () => {
    const OTHER_CONV = '99999999-9999-4999-8999-999999999999';
    searchState.data = { pages: [{ ...emptyPage, items: [messageHit], total: 1 }] };
    const view = mount();

    searchWith('смета');
    await waitFor(() => {
      expect(vi.mocked(useSearchHits).mock.calls.at(-1)).toEqual([
        expect.objectContaining({ q: 'смета', conversationId: CONV }),
        { enabled: true },
      ]);
    });

    vi.mocked(useSearchHits).mockClear();
    view.rerender(
      <ChatSearchPanel
        conversationId={OTHER_CONV}
        isFavorites={false}
        active
        overFiles={false}
        onBack={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Поле сброшено мгновенно, ни один вызов useSearchHits в новой беседе не включился со старым запросом.
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
    const leaked = vi
      .mocked(useSearchHits)
      .mock.calls.some(
        ([req, opts]) => req.conversationId === OTHER_CONV && opts?.enabled && req.q === 'смета',
      );
    expect(leaked).toBe(false);
  });

  it('показывает пометку автосмены раскладки, когда сервер вернул correctedQuery (#1807)', async () => {
    searchState.data = {
      pages: [{ ...emptyPage, items: [messageHit], total: 1, correctedQuery: 'трубы' }],
    };
    mount();

    searchWith('nhe,s');
    await waitFor(() => {
      const banner = screen.getByTestId('chat-search-layout-banner');
      expect(banner.textContent).toContain(ui.search.layoutSwitchedPrefix);
      expect(banner.textContent).toContain('«трубы»');
    });
  });
});
