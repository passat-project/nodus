// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SearchFacets, SearchMode, SearchSourceType } from '@nodus/contracts';

import { useStableSemanticFacets, type StableSemanticFacetsInput } from './use-smart-search.js';

/** Создаёт входные параметры хука с умолчаниями для тестов стабилизации фасетов. */
function makeInput(overrides: Partial<StableSemanticFacetsInput> = {}): StableSemanticFacetsInput {
  return {
    open: true,
    scopeKey: 'user-1\0аммиак\0\0any',
    activeMode: 'semantic' as SearchMode,
    responseMode: 'semantic' as SearchMode,
    isPlaceholderData: false,
    types: [] as SearchSourceType[],
    facets: {} as SearchFacets['types'],
    canCapture: false,
    ...overrides,
  };
}

/** Проверяет, что переключение табов внутри Умного поиска не заменяет фасеты соседних табов сырыми лексическими счётчиками (#1269). */
describe('useStableSemanticFacets (#1269)', () => {
  it('удерживает семантические фасеты невыбранных типов, не прыгает в 0 на placeholderData и чистит снимок при закрытии', () => {
    const initial = makeInput({
      facets: { letter: 3, message: 5, task: 2 },
      canCapture: true,
    });
    const { result, rerender } = renderHook((props) => useStableSemanticFacets(props), {
      initialProps: initial,
    });
    expect(result.current).toEqual({ letter: 3, message: 5, task: 2 });

    // Во время `isPlaceholderData === true` (летит GPU-запрос) кликнутый таб `message` НЕ прыгает в 0 от прошлого ответа.
    rerender(
      makeInput({
        types: ['message'],
        isPlaceholderData: true,
        facets: { letter: 0, message: 0, task: 120 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 3, message: 5, task: 2 });

    // Ответ пришёл: выбранный `message` обновляется (8), соседние табы держат снимок «Все» (letter: 3, task: 2).
    rerender(
      makeInput({
        types: ['message'],
        isPlaceholderData: false,
        facets: { letter: 0, message: 8, task: 120 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 3, message: 8, task: 2 });

    // Закрытие окна очищает снимок, чтобы при следующем открытии/перелогине не всплыли чужие фасеты.
    rerender(makeInput({ open: false, types: ['message'], facets: {} }));
    rerender(
      makeInput({
        open: true,
        types: ['message'],
        facets: { letter: 1, message: 4, task: 0 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 1, message: 4, task: 0 });
  });

  it('при деградации ответа в instant или смене userId/scopeKey возвращает серверные фасеты без подмешивания', () => {
    const { result, rerender } = renderHook((props) => useStableSemanticFacets(props), {
      initialProps: makeInput({
        facets: { letter: 3, message: 5 },
        canCapture: true,
      }),
    });
    rerender(
      makeInput({
        scopeKey: 'user-2\0аммиак\0\0any',
        types: ['message'],
        facets: { letter: 0, message: 1 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 0, message: 1 });

    rerender(
      makeInput({
        responseMode: 'instant',
        types: ['message'],
        facets: { letter: 0, message: 2 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 0, message: 2 });
  });

  it('при смене projectId/period на выбранной вкладке удерживает стабильные фасеты во время isPlaceholderData и сбрасывает старый snapshot (#1269)', () => {
    const { result, rerender } = renderHook((props) => useStableSemanticFacets(props), {
      initialProps: makeInput({
        scopeKey: 'user-1\0насос\0proj-A\0any',
        facets: { letter: 3, message: 5 },
        canCapture: true,
      }),
    });
    rerender(
      makeInput({
        scopeKey: 'user-1\0насос\0proj-A\0any',
        types: ['message'],
        facets: { letter: 0, message: 6 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 3, message: 6 });

    // Меняем проект на `proj-B`: пока летит GPU-запрос (`isPlaceholderData: true`), не мигаем сырым `{ letter: 0 }`.
    rerender(
      makeInput({
        scopeKey: 'user-1\0насос\0proj-B\0any',
        types: ['message'],
        isPlaceholderData: true,
        facets: { letter: 0, message: 6 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 3, message: 6 });

    // Ответ по `proj-B` пришёл (`isPlaceholderData: false`): показываем реальные фасеты `proj-B`.
    rerender(
      makeInput({
        scopeKey: 'user-1\0насос\0proj-B\0any',
        types: ['message'],
        isPlaceholderData: false,
        facets: { letter: 1, message: 2 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 1, message: 2 });

    // Возврат на «Все» (`types: []`) при `isPlaceholderData: true` удерживает стабильные фасеты без обнуления.
    rerender(
      makeInput({
        scopeKey: 'user-1\0насос\0proj-B\0any',
        types: [],
        isPlaceholderData: true,
        facets: { letter: 0, message: 2 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 1, message: 2 });

    // Смена `userId` при `open: true` и `isPlaceholderData: true` НЕ отдаёт фасеты предыдущего пользователя.
    rerender(
      makeInput({
        scopeKey: 'user-2\0насос\0proj-B\0any',
        types: ['message'],
        isPlaceholderData: true,
        facets: { letter: 0, message: 0 },
        canCapture: false,
      }),
    );
    expect(result.current).toEqual({ letter: 0, message: 0 });
  });
});
