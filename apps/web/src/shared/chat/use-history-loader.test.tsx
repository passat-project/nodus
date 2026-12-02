// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FeedLayout, GAP, IntersectionObserverStub, ROW_H } from './feed-layout.js';
import { blocksOf, m, mountFeed, resetFeed } from './feed-window.fixture.js';
import { MAX_AUTO_PAGES } from './use-history-loader.js';

/** Шаг блока (ряд + зазор). */
const STEP = ROW_H + GAP;

afterEach(() => {
  resetFeed();
  vi.useRealTimers();
});

/** Лента у верха: «a» — старейший блок, ниже — ряды-заполнители; читатель на scrollTop. */
function mountAtTop(scrollTop: number, onLoadMore: () => Promise<boolean>, fill = 30) {
  const layout = new FeedLayout();
  const tail = Array.from({ length: fill }, (_, i) => `f${i}`);
  const loaded: string[] = [];
  const loader = (items: string[], hasMore = true) => ({
    items: items.map(m),
    hasMore,
    onLoadMore,
  });
  const feed = mountFeed(layout, blocksOf('a', ...tail), loader(['a', ...tail]));
  feed.scrollTo(scrollTop);

  /** Коммит страницы из одного поста: новый старейший блок, рисуется вся загруженная история. */
  const commitPage = (id: string): void => {
    loaded.unshift(id);
    const items = [...loaded, 'a', ...tail];
    feed.renderBlocks(blocksOf(...items), loader(items));
  };
  /** Страница без высоты (одни ответы треда): в кэше есть, в ленте строки нет. */
  const commitRepliesOnly = (): void => {
    loaded.unshift(`r${loaded.length}`);
    feed.renderBlocks(blocksOf('a', ...tail), loader([...loaded, 'a', ...tail]));
  };
  return { ...feed, layout, tail, loader, commitPage, commitRepliesOnly };
}

const trigger = async (): Promise<void> => {
  await act(async () => {
    IntersectionObserverStub.last!.emit(true);
  });
};
/** Полёт страницы завершается (микрозадачи). */
const settle = async (): Promise<void> => {
  await act(async () => {});
};

describe('useHistoryLoader — непрерывная догрузка (#1125) на окне ленты (#1134)', () => {
  it('короткая страница: следующая грузится сама после отрисовки, пока сентинел в зоне', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { layout, commitPage } = mountAtTop(560, onLoadMore); // зона — 600px

    await trigger();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    // Компенсация ровно одна (#1133): страница 52 px — сдвиг 52 px, не 104.
    commitPage('p1'); // 560 → 612: ещё в зоне — следующая грузится сама
    expect(layout.scrollTop).toBe(560 + STEP);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
    await settle(); // вторая страница пришла
    commitPage('p2'); // 612 → 664: вне зоны
    expect(layout.scrollTop).toBe(560 + 2 * STEP);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it('чужой преппенд (первая отрисовка ленты, прыжок назад) цепочку не продолжает', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { tail, loader, renderBlocks, viewport } = mountAtTop(560, onLoadMore); // сентинел в зоне, загрузки нет

    renderBlocks(blocksOf('x', 'a', ...tail), loader(['x', 'a', ...tail]));
    await settle();
    expect(onLoadMore).not.toHaveBeenCalled();
    expect(viewport.scrollTop).toBe(560 + STEP); // место читателя держит окно
  });

  it('страница без высоты (одни ответы тредов): пачка с потолком, пауза, снова пачка', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const onLoadMore = vi.fn(async () => true);
    const { commitRepliesOnly } = mountAtTop(100, onLoadMore);

    await trigger();
    for (let page = 1; page <= MAX_AUTO_PAGES + 1; page += 1) {
      commitRepliesOnly();
      await settle();
    }
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_PAGES + 1); // триггер + потолок продолжений

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_PAGES + 2); // не тупик: новая пачка
  });

  it('отказ сети повторяется по нарастающей паузе, пока читатель у верха', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const onLoadMore = vi.fn(async () => false);
    const { layout, scrollTo } = mountAtTop(100, onLoadMore);

    await trigger();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2); // повтор через секунду
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2); // пауза выросла вдвое
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(3);

    scrollTo(layout.contentHeight); // читатель ушёл вниз — повторов больше нет
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(3);
  });

  it('история исчерпана — таймер повторов не перезапрашивает', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const onLoadMore = vi.fn(async () => false);
    const { tail, loader, renderBlocks } = mountAtTop(100, onLoadMore);
    await trigger();
    // Страницы принесли nextCursor: null.
    renderBlocks(blocksOf('a', ...tail), loader(['a', ...tail], false));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('спрятанная лента (нулевая высота) не выкачивает историю', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { layout } = mountAtTop(0, onLoadMore);
    layout.viewportHeight = 0;

    await trigger();
    await settle();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('прыжок вниз во время полёта гасит цепочку', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { layout, commitPage, scrollTo } = mountAtTop(560, onLoadMore, 80);
    await trigger();

    scrollTo(3000); // читатель прыгнул вниз, пока страница была в пути
    commitPage('p1');
    expect(layout.scrollTop).toBe(3000 + STEP); // пришедшая страница ленту не дёргает
    expect(onLoadMore).toHaveBeenCalledTimes(1); // сентинел далеко выше зоны — продолжения нет
  });

  it('коммит пришёл раньше конца полёта — цепочку продолжает конец полёта', async () => {
    let finishPage: (arrived: boolean) => void = () => undefined;
    const onLoadMore = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishPage = resolve;
        }),
    );
    const { layout, commitPage } = mountAtTop(560, onLoadMore);
    await trigger();

    commitPage('p1'); // сервер ещё не ответил, страница уже отрисована
    expect(layout.scrollTop).toBe(560 + STEP);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishPage(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it('тред с корнем первым: короткая догрузка продолжает цепочку по смене первого ответа (#1089)', async () => {
    const layout = new FeedLayout();
    const tail = Array.from({ length: 30 }, (_, i) => `f${i}`);
    const onLoadMore = vi.fn(async () => true);
    const loader = (items: string[], hasMore = true) => ({
      items: items.map(m),
      hasMore,
      onLoadMore,
      threadRootId: 'root',
    });
    const feed = mountFeed(layout, blocksOf('root', 'a', ...tail), loader(['root', 'a', ...tail]));
    feed.scrollTo(400);

    await trigger();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    // Корень остаётся в items[0], новый ответ встаёт в items[1] — цепочка продолжается.
    feed.renderBlocks(blocksOf('root', 'p1', 'a', ...tail), loader(['root', 'p1', 'a', ...tail]));
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
