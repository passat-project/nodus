// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type SearchHit, type SearchResponse } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  openHit: vi.fn(),
}));

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: mocks.api };
});
vi.mock('../lib/open-result.js', () => ({ useOpenSearchHit: () => mocks.openHit }));
vi.mock('../model/use-recent-searches.js', () => ({
  useRecentSearches: () => ({ items: [], push: vi.fn(), clear: vi.fn() }),
}));
vi.mock('../../../shared/chat/composer-focus.js', () => ({
  registerComposer: vi.fn(),
  unregisterComposer: vi.fn(),
  focusComposerWhenFree: vi.fn(),
}));
vi.mock('../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));
vi.mock('../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [] } }),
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

const hitOne = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'message',
  title: 'Общий чат',
  snippet: '\u0001всем ку\u0002, коллеги',
  score: 0.92,
  match: 'exact',
  reasons: ['body'],
  sourceCreatedAt: '2026-12-05T09:00:00.000Z',
  meta: {
    conversationId: '22222222-2222-4222-8222-222222222222',
    conversationType: 'group',
    conversationLabel: 'Общий чат',
    taskNumber: null,
    regNumber: null,
    messageId: '11111111-1111-4111-8111-111111111111',
    seq: 1,
    threadRootId: null,
    authorId: '33333333-3333-4333-8333-333333333333',
    authorName: 'Иван Петров',
    createdAt: '2026-12-05T09:00:00.000Z',
  },
} as unknown as SearchHit;

const respMessages: SearchResponse = {
  items: [hitOne],
  nextCursor: 'c-2',
  total: 66,
  totalCapped: false,
  facets: { types: { message: 66 } },
  hint: null,
  mode: 'instant',
  semanticAvailable: true,
  tookMs: 9,
};

const respTasks: SearchResponse = {
  items: [],
  nextCursor: null,
  total: 0,
  totalCapped: false,
  facets: { types: {} },
  hint: null,
  mode: 'instant',
  semanticAvailable: true,
  tookMs: 5,
};

/** Создаёт отложенный промис для точного контроля гонок запросов в интеграционных тестах. */
function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Продвигает фейковые таймеры и сбрасывает очередь TanStack Query (`setTimeout(0)` notifyManager). */
async function flushTimers(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Монтирует `<SearchCommand />` с реальными `QueryClient`, `useSearchHits` и `useDebouncedValue`. */
function mountRealSearch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SearchCommand />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.api.mockReset();
  mocks.openHit.mockReset();
  useAuthStore.setState({ user: { id: 'user-1', modules: [] } } as never);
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
 * Компонентно-интеграционные тесты гонок состояний `SearchCommand` с реальными
 * `useDebouncedValue`, `useSearchHits` и `QueryClient` (#1264, H1/H4/M6).
 */
describe('SearchCommand — гонки состояний с реальным дебаунсом и QueryClient (#1264)', () => {
  it('быстрая очистка × и ввод нового слова быстрее 200 мс не возвращают старую выдачу и серые фасеты', async () => {
    mocks.api.mockImplementation((path: string) =>
      Promise.resolve(path.includes('q=%D0%B2%D1%81%D0%B5%D0%BC') ? respMessages : respTasks),
    );
    mountRealSearch();
    const input = screen.getByRole('combobox', { name: ui.search.title });

    fireEvent.change(input, { target: { value: 'всем ку' } });
    await flushTimers(220);
    expect(screen.getByText('66')).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(1);

    // Очищаем крестиком и уже через 50 мс (< 200 мс дебаунса) печатаем новое слово.
    fireEvent.click(screen.getByRole('button', { name: ui.search.clear }));
    await flushTimers(50);
    fireEvent.change(input, { target: { value: 'договор' } });

    // Старая выдача, цифра 66 и приглушённые пилюли НЕ возвращаются на промежуточных кадрах.
    expect(screen.queryByText('66')).toBeNull();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    for (const pill of screen.getAllByRole('checkbox')) {
      expect(pill.className).not.toContain('text-muted-foreground/55');
    }

    await flushTimers(220);
    expect(mocks.api).toHaveBeenLastCalledWith(
      expect.stringContaining('q=%D0%B4%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80'),
      expect.any(Object),
    );
  });

  it('закрытие окна во время летящего semantic-запроса отменяет AbortSignal и не шлёт фантомный mode=instant', async () => {
    const signals: AbortSignal[] = [];
    const pendingSemantic = createDeferred<SearchResponse>();
    mocks.api.mockImplementation((_path: string, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return pendingSemantic.promise;
    });
    mountRealSearch();
    const input = screen.getByRole('combobox', { name: ui.search.title });

    fireEvent.change(input, { target: { value: 'ширина' } });
    fireEvent.click(screen.getByTestId('search-smart-button'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api.mock.calls[0]?.[0]).toContain('mode=semantic');
    expect(signals[0]?.aborted).toBe(false);

    // Закрываем окно (как по Esc): летящий запрос отменяется, фантомный mode=instant не стартует.
    act(() => {
      useSearchStore.getState().close();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(mocks.api).toHaveBeenCalledTimes(1);
  });

  it('Enter/стрелки заблокированы поверх скелетона и ошибки; ошибка и скелетон не рисуются одновременно; повторный клик во время isFetching не обрывает запрос', async () => {
    const pendingRetry = createDeferred<SearchResponse>();
    const pendingSemantic = createDeferred<SearchResponse>();
    mocks.api
      .mockResolvedValueOnce(respMessages)
      .mockImplementationOnce(() => pendingSemantic.promise)
      .mockRejectedValueOnce(new ApiError('SEARCH_UNAVAILABLE', 'network down', 400))
      .mockImplementationOnce(() => pendingRetry.promise);

    mountRealSearch();
    const input = screen.getByRole('combobox', { name: ui.search.title });

    // 1. Загрузили выдачу instant → запускаем Умный поиск → через > 300 мс показан скелетон.
    fireEvent.change(input, { target: { value: 'всем ку' } });
    await flushTimers(220);
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('search-smart-button'));
    await flushTimers(350);
    expect(screen.getByTestId('search-semantic-skeleton')).toBeTruthy();

    // Поверх скелетона стрелки и Enter не открывают скрытый результат из кэша instant.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openHit).not.toHaveBeenCalled();

    // 2. Semantic падает с ошибкой (переходим к новому запросу для чистого отказа):
    fireEvent.change(input, { target: { value: 'ошибка сети' } });
    fireEvent.click(screen.getByTestId('search-smart-button'));
    await flushTimers(20);
    expect(screen.getByText(ui.search.errorTitle)).toBeTruthy();

    // Поверх ошибки Enter не открывает результат.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openHit).not.toHaveBeenCalled();

    // 3. Повторный запуск Умного поиска после ошибки: запускает 1 retry; повторный клик во время
    // isFetching игнорируется; через > 300 мс показывается скелетон БЕЗ одновременной ошибки.
    const callsBeforeRetry = mocks.api.mock.calls.length;
    fireEvent.click(screen.getByTestId('search-smart-button'));
    await flushTimers(0);
    expect(mocks.api.mock.calls.length).toBe(callsBeforeRetry + 1);

    // Двойной клик и Ctrl+Enter во время летящего запроса не плодят повторных вызовов.
    fireEvent.click(screen.getByTestId('search-smart-button'));
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(mocks.api.mock.calls.length).toBe(callsBeforeRetry + 1);

    await flushTimers(350);
    expect(screen.getByTestId('search-semantic-skeleton')).toBeTruthy();
    expect(screen.queryByText(ui.search.errorTitle)).toBeNull();
  });

  it('правка текста сразу после Умного поиска не шлёт фантомный mode=instant по старому запросу', async () => {
    mocks.api.mockResolvedValue(respTasks);
    mountRealSearch();
    const input = screen.getByRole('combobox', { name: ui.search.title });

    // Вводим «договор», ждём дебаунс и запускаем Умный поиск.
    fireEvent.change(input, { target: { value: 'договор' } });
    await flushTimers(220);
    fireEvent.click(screen.getByTestId('search-smart-button'));
    await flushTimers(20);

    mocks.api.mockClear();

    // Начинаем править текст на «договор 2»: до истечения 200 мс debounced ещё держит «договор»,
    // но фантомный instant-запрос по «договор» уйти не должен.
    fireEvent.change(input, { target: { value: 'договор 2' } });
    await flushTimers(50);
    expect(mocks.api).not.toHaveBeenCalled();

    // По истечении дебаунса уходит ровно один instant-запрос по новому «договор 2».
    await flushTimers(200);
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api).toHaveBeenCalledWith(
      expect.stringContaining('q=%D0%B4%D0%BE%D0%B3%D0%BE%D0%B2%D0%BE%D1%80+2'),
      expect.any(Object),
    );
  });
});
