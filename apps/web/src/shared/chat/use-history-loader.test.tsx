// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FeedLayout,
  IntersectionObserverStub,
  ROW_H,
  m,
  mountFeed,
  never,
  probe,
} from './history-loader.fixture.js';
import { MAX_AUTO_PAGES } from './use-history-loader.js';

function resetFeed(): void {
  probe.loadOlder = null;
  cleanup();
  document.body.innerHTML = '';
}

describe('useHistoryLoader — позиция чтения при преппенде (#1125)', () => {
  afterEach(resetFeed);

  /** Страница в пути: якорь снят. */
  function startPage(): void {
    void act(() => {
      void probe.loadOlder!();
    });
  }

  it('у самого верха (scrollTop = 0) строки не уезжают', () => {
    const layout = new FeedLayout('a', 'b');
    const { renderItems } = mountFeed(layout, [m('a'), m('b')], never);
    // scrollTop = 0: браузерная компенсация прокрутки на нуле подавлена.
    startPage();

    layout.prepend('old'); // страница пришла, читатель всё ещё на нуле
    renderItems([m('old'), m('a'), m('b')]);
    expect(layout.scrollTop).toBe(ROW_H);
  });

  it('чужой рост за время полёта не считается — докручивается ровно страница', () => {
    const layout = new FeedLayout('a', 'b', 'c', 'd');
    const { renderItems } = mountFeed(layout, [m('a'), m('b'), m('c'), m('d')], never);
    layout.scrollTop = 80; // видны «c» и «d», выше — старые «a», «b»
    startPage();

    // Картинка в старом сообщении «b» доехала (+25): взгляд уже удержал браузер.
    layout.grow('b', 25);
    layout.scrollTop += 25;
    layout.topById.set('new', (layout.topById.get('d') ?? 0) + ROW_H); // в хвосте пишут
    renderItems([m('a'), m('b'), m('c'), m('d'), m('new')]);
    expect(layout.scrollTop).toBe(105);

    layout.prepend('old');
    renderItems([m('old'), m('a'), m('b'), m('c'), m('d'), m('new')]);
    expect(layout.scrollTop).toBe(105 + ROW_H); // не 105 + 25 + ROW_H
  });

  it('докрутка читателя во время полёта сохраняется — инерция не отматывается', () => {
    const layout = new FeedLayout('a', 'b', 'c');
    const { renderItems } = mountFeed(layout, [m('a'), m('b'), m('c')], never);
    layout.scrollTop = 80;
    startPage();

    layout.scrollTop = 40; // читатель продолжил крутить вверх
    layout.prepend('old');
    renderItems([m('old'), m('a'), m('b'), m('c')]);
    expect(layout.scrollTop).toBe(40 + ROW_H);
  });

  it('аппенд и патч состава якорь не расходуют — настоящий преппенд компенсируется', () => {
    const layout = new FeedLayout('a', 'b', 'c');
    const { renderItems } = mountFeed(layout, [m('a'), m('b'), m('c')], never);
    layout.scrollTop = 80;
    startPage();

    layout.topById.set('new', (layout.topById.get('c') ?? 0) + ROW_H);
    renderItems([m('a'), m('b'), m('c'), m('new')]); // чужое сообщение в хвост
    expect(layout.scrollTop).toBe(80);

    layout.prepend('old');
    renderItems([m('old'), m('a'), m('b'), m('c'), m('new')]);
    expect(layout.scrollTop).toBe(80 + ROW_H);
  });

  it('пересборка серий (DOM строк перевставлен) не теряет якорь — строка ищется по id', () => {
    const layout = new FeedLayout('a', 'b');
    const { renderItems } = mountFeed(layout, [m('a'), m('b')], never);
    layout.scrollTop = 40;
    startPage();

    layout.prepend('old');
    renderItems([m('old'), m('a'), m('b')], 'series-2:');
    expect(layout.scrollTop).toBe(40 + ROW_H);
  });

  it('отказ ленту не дёргает и не оставляет якоря: поздний преппенд ленту не крутит', async () => {
    const layout = new FeedLayout('a', 'b');
    const { renderItems } = mountFeed(layout, [m('a'), m('b')], async () => false);
    layout.scrollTop = 40;
    await act(async () => {
      await probe.loadOlder!();
    });

    layout.prepend('old'); // преппенд другого происхождения (прыжок назад)
    renderItems([m('old'), m('a'), m('b')]);
    expect(layout.scrollTop).toBe(40);
  });
});

describe('useHistoryLoader — непрерывная догрузка (#1125)', () => {
  afterEach(() => {
    resetFeed();
    vi.useRealTimers();
  });

  /** Лента у верха: сентинел — первый элемент, читатель на scrollTop от него. */
  function mountAtTop(scrollTop: number, onLoadMore: () => Promise<boolean>) {
    const layout = new FeedLayout('a');
    layout.sentinelTop = 0;
    layout.scrollTop = scrollTop;
    const feed = mountFeed(layout, [m('a')], onLoadMore);
    const loaded: string[] = [];
    /** Коммит страницы из одного поста: сверху +ROW_H, рисуется вся загруженная история. */
    const commitPage = (id: string): void => {
      layout.prepend(id);
      loaded.unshift(id);
      feed.renderItems([...loaded, 'a'].map(m));
    };
    return { ...feed, layout, commitPage };
  }

  const trigger = async (): Promise<void> => {
    await act(async () => {
      IntersectionObserverStub.last!.emit(true);
    });
  };
  /** Полёт страницы завершается (микрозадачи), данных тест не рисует. */
  const settle = async (): Promise<void> => {
    await act(async () => {});
  };

  it('короткая страница: следующая грузится сама после отрисовки, пока сентинел в зоне', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { layout, commitPage } = mountAtTop(560, onLoadMore); // зона — 600px

    await trigger();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    commitPage('p1'); // 560 → 600: ещё в зоне — следующая грузится сама
    expect(layout.scrollTop).toBe(600);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
    await settle(); // вторая страница пришла
    commitPage('p2'); // 600 → 640: вне зоны
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it('чужой преппенд (первая отрисовка ленты, прыжок назад) цепочку не продолжает', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { renderItems } = mountAtTop(560, onLoadMore); // сентинел в зоне, загрузки нет

    renderItems([m('x'), m('a')]);
    await settle();
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('страница без высоты (одни ответы тредов): пачка с потолком, пауза, снова пачка', async () => {
    vi.useFakeTimers();
    const onLoadMore = vi.fn(async () => true);
    const { renderItems } = mountAtTop(100, onLoadMore);
    let replies = 0;
    const commitRepliesOnly = (): void => renderItems([m(`r${++replies}`), m('a')]);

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
    vi.useFakeTimers();
    const onLoadMore = vi.fn(async () => false);
    const { layout } = mountAtTop(100, onLoadMore);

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

    layout.scrollTop = 5000; // читатель ушёл вниз — повторов больше нет
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(3);
  });

  it('история исчерпана — таймер повторов не перезапрашивает', async () => {
    vi.useFakeTimers();
    const onLoadMore = vi.fn(async () => false);
    const { renderItems } = mountAtTop(100, onLoadMore);
    await trigger();
    renderItems([m('a')], '', false); // страницы принесли nextCursor: null

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('спрятанная лента (нулевая высота) не выкачивает историю', async () => {
    const onLoadMore = vi.fn(async () => true);
    mountAtTop(0, onLoadMore).layout.viewportHeight = 0;

    await trigger();
    await settle();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('прыжок вниз во время полёта гасит цепочку', async () => {
    const onLoadMore = vi.fn(async () => true);
    const { layout, commitPage } = mountAtTop(560, onLoadMore);
    await trigger();

    layout.scrollTop = 3000; // читатель прыгнул вниз, пока страница была в пути
    commitPage('p1');
    expect(layout.scrollTop).toBe(3040); // пришедшая страница ленту не дёргает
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
    expect(layout.scrollTop).toBe(600);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishPage(true);
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
