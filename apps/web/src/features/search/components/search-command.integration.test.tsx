// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type SearchHit, type SearchResponse } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  openHit: vi.fn(),
  recentItems: ['всем ку'] as string[],
}));

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: mocks.api };
});
vi.mock('../lib/open-result.js', () => ({ useOpenSearchHit: () => mocks.openHit }));
vi.mock('../model/use-recent-searches.js', () => ({
  useRecentSearches: () => ({ items: mocks.recentItems, push: vi.fn(), clear: vi.fn() }),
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

import { useAuthStore } from '../../../shared/auth-store.js';
import { useSearchStore } from '../model/search-store.js';
import { SearchCommand } from './search-command.js';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

const messageHit = {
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

const responseWith66Messages: SearchResponse = {
  items: [messageHit],
  nextCursor: 'cursor-2',
  total: 66,
  totalCapped: false,
  facets: { types: { message: 66 } },
  hint: null,
  mode: 'instant',
  semanticAvailable: true,
  tookMs: 9,
};

/** Рендерит `<SearchCommand />` с реальным `QueryClient`, `useSearchHits` и `useDebouncedValue`. */
function mountSearchCommand() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SearchCommand />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.openHit.mockReset();
  mocks.api.mockResolvedValue(responseWith66Messages);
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
 * Интеграционный тест окна `Ctrl+K` с настоящим `QueryClient` + `useSearchHits` (#1264):
 * подтверждает отсутствие залипания фасетов (`message: 66`), серых пилюль и кнопки «Показать ещё»
 * после очистки поля или закрытия окна, а также мгновенный запуск по клику на недавний запрос.
 */
describe('SearchCommand — интеграция с реальным QueryClient и useSearchHits (#1264)', () => {
  it('после поиска «всем ку» (фасет message: 66) очистка поля и закрытие окна полностью сбрасывают фасеты и серые пилюли', async () => {
    mountSearchCommand();
    const input = screen.getByPlaceholderText(ui.search.placeholder);

    fireEvent.change(input, { target: { value: 'всем ку' } });

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: /Сообщения.*66/ })).toBeTruthy();
    });
    // Нулевые пилюли приглушены, пока в выдаче есть фасеты.
    const tasksPill = screen.getByRole('checkbox', { name: new RegExp(ui.search.types.task) });
    expect(tasksPill.className).toContain('text-muted-foreground/55');
    expect(screen.getByRole('button', { name: ui.search.showMore })).toBeTruthy();

    // Очистка крестиком сбрасывает фасеты: цифра 66 и приглушённое состояние пилюль исчезают мгновенно.
    fireEvent.click(screen.getByRole('button', { name: ui.search.clear }));
    expect(screen.queryByText('66')).toBeNull();
    expect(screen.queryByRole('button', { name: ui.search.showMore })).toBeNull();
    for (const pill of screen.getAllByRole('checkbox')) {
      expect(pill.className).not.toContain('text-muted-foreground/55');
    }

    // Повторный поиск → закрытие окна → повторное открытие: фасеты и пилюли снова полностью чистые.
    fireEvent.change(input, { target: { value: 'всем ку' } });
    await waitFor(() => {
      expect(screen.getByText('66')).toBeTruthy();
    });

    act(() => {
      useSearchStore.getState().close();
    });
    act(() => {
      useSearchStore.getState().openSearch();
    });

    expect(screen.queryByText('66')).toBeNull();
    for (const pill of screen.getAllByRole('checkbox')) {
      expect(pill.className).not.toContain('text-muted-foreground/55');
    }
  });

  it('клик по недавнему запросу запускает поиск мгновенно (без ожидания дебаунса 200 мс) и фокусирует поле', async () => {
    mountSearchCommand();
    const input = screen.getByPlaceholderText(ui.search.placeholder);

    // Кликаем по недавнему запросу «всем ку» — api вызывается сразу (immediateQuery), не через 200 мс.
    fireEvent.click(screen.getByRole('button', { name: 'всем ку' }));
    expect(document.activeElement).toBe(input);

    await waitFor(
      () => {
        expect(mocks.api).toHaveBeenCalledWith(
          expect.stringContaining('/search?'),
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      },
      { timeout: 100 },
    );
  });
});
