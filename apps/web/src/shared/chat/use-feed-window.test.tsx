// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FeedBlock } from './use-feed-window.js';
import { FeedLayout, GAP, ROW_H } from './feed-layout.js';
import { heightMemory } from './feed-window-heights.js';
import { block, blocksOf, ids, mountFeed, probe, resetFeed } from './feed-window.fixture.js';

/** Шаг блока (ряд + зазор) и шапка колонки над первым блоком. */
const STEP = ROW_H + GAP;
const HEADER = 20 + GAP;
const page = (count: number): FeedBlock[] =>
  blocksOf(...ids(0, count).map((id) => `p${id.slice(1)}`));

const domBlocks = (): (string | null)[] =>
  [...document.querySelectorAll('[data-feed-block]')].map((el) =>
    el.getAttribute('data-feed-block'),
  );
const spacerHeight = (edge: 'top' | 'bottom'): number =>
  Number.parseFloat(
    (document.querySelector(`[data-feed-spacer="${edge}"]`) as HTMLElement).style.height,
  );

afterEach(resetFeed);

/** Лента из `total` блоков по одному ряду; читатель у низа (прокрутка 0). */
function mounted(total: number) {
  const layout = new FeedLayout();
  const feed = mountFeed(layout, blocksOf(...ids(0, total)));
  return { layout, ...feed };
}
/** Прокрутка, при которой блок `b<index>` стоит в `screen` px от верхнего края. */
const atBlock = (index: number, screen = 0): number => HEADER + index * STEP - screen;

describe('useFeedWindow — окно ленты (#1134)', () => {
  it('стартовое окно — хвост, закрывающий экран с запасом; скрытое сверху — распорка точной высоты', () => {
    const { layout } = mounted(300);
    // Хвост адаптивный: (экран 600 + запас 900) / оценка 64 + 2 = 26 блоков.
    // Константные 150 блоков (~450 сообщений) держали главный поток 1,4 с.
    expect(domBlocks()).toEqual(ids(274, 300));
    // Скрытые блоки ни разу не мерились — оценены по только что измеренным.
    expect(spacerHeight('top')).toBe(274 * STEP - GAP);
    expect(spacerHeight('bottom')).toBe(0);
    // Низ ленты настоящий: последний блок вплотную к метке просмотров.
    expect(layout.screenTop('[data-feed-block="b299"]')).toBe(atBlock(299));
  });

  it('прокрутка к середине: окно переставляется вокруг экрана, видимый ряд не сдвинулся', () => {
    const { layout, scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20)); // b100 у края экрана, b99 наполовину над краем
    expect(domBlocks()).toEqual(ids(82, 129));
    expect(spacerHeight('top')).toBe(82 * STEP - GAP);
    expect(spacerHeight('bottom')).toBe(300 * STEP - 129 * STEP - GAP);
    expect(layout.screenTop('[data-message-id="b99"]')).toBe(-32);
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(20);
  });

  it('запас окна держится: прокрутка в пределах запаса окно не переставляет', () => {
    const { scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20));
    scrollTo(atBlock(100, 20) + 100);
    expect(domBlocks()).toEqual(ids(82, 129));
    // Запас снизу меньше половины — окно уходит вниз.
    scrollTo(atBlock(100, 20) + 500);
    expect(domBlocks()).toEqual(ids(92, 139));
  });

  it('к самому верху: распорка сверху пуста, первый блок — сразу за сентинелом', () => {
    const { layout, scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20));
    scrollTo(0);
    expect(domBlocks()[0]).toBe('b0');
    expect(spacerHeight('top')).toBe(0);
    expect(layout.screenTop('[data-feed-block="b0"]')).toBe(HEADER);
  });

  it('догрузка страницы в середине: сдвиг ровно на высоту страницы, новые блоки за окном', () => {
    const { layout, renderBlocks, scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20));
    renderBlocks([...page(40), ...blocksOf(...ids(0, 300))]);
    expect(layout.scrollTop).toBe(atBlock(100, 20) + 40 * STEP);
    expect(layout.screenTop('[data-message-id="b99"]')).toBe(-32);
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(20);
    expect(domBlocks()).toEqual(ids(82, 129));
    // Распорка сверху — страница и прежние блоки над окном.
    expect(spacerHeight('top')).toBe(122 * STEP - GAP);
  });

  it('короткая лента, читатель у начала: страница встаёт сверху, сдвиг не режется потолком прокрутки', () => {
    const { layout, renderBlocks, scrollTo } = mounted(30);
    scrollTo(0); // читатель у самого начала загруженной истории
    // Потолок прокрутки до страницы — ~1000 px, страница — 2080 px: сдвиг ДО
    // распорки обрезался бы, и читателя отбросило бы на страницу выше.
    renderBlocks([...page(40), ...blocksOf(...ids(0, 30))]);
    expect(layout.scrollTop).toBe(40 * STEP);
    expect(layout.screenTop('[data-feed-block="b0"]')).toBe(HEADER);
    // Читатель не у низа: окно осталось на его блоках, страница — за окном.
    expect(domBlocks()[0]).toBe('b0');
    expect(spacerHeight('top')).toBe(40 * STEP - GAP);
  });

  it('прыжок за окно (бегунок): блок у края экрана на месте, скрытые блоки измеряются по пути', () => {
    const { layout, renderBlocks, scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20));
    // В странице один блок с картинкой (340 px): скрытый, он оценён в 40.
    layout.extraOf.set('p35', 300);
    renderBlocks([...page(40), ...blocksOf(...ids(0, 300))]);
    const before = layout.scrollTop;
    scrollTo(before - 5000); // читатель ушёл вверх, p35 входит в окно
    const tall = document.querySelector('[data-feed-block="p35"]');
    expect(tall && layout.rectOf(tall).height).toBe(340);
    // Ряд у края экрана стоит там же, что по оценке, — плюс поправка на картинку.
    expect(layout.screenTop('[data-message-id="b3"]')).toBe(-24);
    expect(layout.scrollTop).toBe(before - 5000 + 300);
  });

  it('средняя высота не дёргает ещё не измеренные блоки: оценка живёт до измерения', () => {
    const { layout, renderBlocks, resize, scrollTo } = mounted(300);
    scrollTo(atBlock(100, 20));
    // В окне измерен высокий блок — средняя оценка выросла.
    layout.extraOf.set('b100', 1000);
    resize();
    renderBlocks([...page(10), ...blocksOf(...ids(0, 300))]);
    // Новые блоки оценены по новой средней; скрытые старые держат свою оценку.
    expect(spacerHeight('top')).toBeCloseTo(10 * (61.28 + GAP) + 82 * STEP - GAP, 1);
    expect(layout.screenTop('[data-message-id="b99"]')).toBe(-32);
  });

  it('рост ряда выше якоря компенсируется', () => {
    const { layout, resize, scrollTo } = mounted(60);
    scrollTo(atBlock(20, -10));
    layout.extraOf.set('b5', 280); // картинка доехала в старом сообщении
    resize();
    expect(layout.screenTop('[data-message-id="b20"]')).toBe(-10);
    expect(layout.scrollTop).toBe(atBlock(20, -10) + 280);
  });

  it('рост ряда ниже якоря ленту не двигает', () => {
    const { layout, resize, scrollTo } = mounted(60);
    scrollTo(atBlock(20, -10));
    layout.extraOf.set('b30', 200);
    resize();
    expect(layout.scrollTop).toBe(atBlock(20, -10));
  });

  it('входящее сообщение в хвост ленту не двигает', () => {
    const { layout, renderBlocks, scrollTo } = mounted(60);
    scrollTo(atBlock(20, -10));
    renderBlocks([...blocksOf(...ids(0, 60)), block('new')]);
    expect(layout.scrollTop).toBe(atBlock(20, -10));
  });

  it('у низа входящее сообщение входит в окно тем же коммитом (без кадра в распорке)', () => {
    const { layout, renderBlocks, scrollTo, viewport } = mounted(300);
    scrollTo(viewport.scrollHeight - layout.viewportHeight); // читатель у самого низа
    const incoming = ids(0, 151).map((id) => `n${id.slice(1)}`);
    renderBlocks([...blocksOf(...ids(0, 300)), ...blocksOf(...incoming)]);
    // Хвост подрезан: окно не растёт бесконечно, сверху — распорка. Размер
    // хвоста — по измеренной высоте (ряд 40 px): (600 + 900) / 40 + 2 = 40.
    expect(domBlocks()[0]).toBe('n111');
    expect(domBlocks().at(-1)).toBe('n150');
    expect(domBlocks()).toHaveLength(40);
    expect(spacerHeight('top')).toBe(411 * STEP - GAP);
    expect(spacerHeight('bottom')).toBe(0);
  });
});

describe('useFeedWindow — прыжок к цели вне окна (reveal)', () => {
  it('окно встаёт к блоку цели, строка приходит смонтированной; якорь переснят', () => {
    const { layout, resize, viewport } = mounted(300);
    const seen: { row: HTMLElement | null } = { row: null };
    let revealed = false;
    act(() => {
      revealed = probe.window!.reveal('b100', (element) => {
        seen.row = element;
        // Как прыжок и место чтения: цель — к верхнему краю экрана (rect — в
        // координатах страницы, вьюпорт стоит ниже шапки).
        viewport.scrollTop += layout.screenTopOf(element) ?? 0;
      });
    });
    expect(revealed).toBe(true);
    expect(seen.row?.dataset.messageId).toBe('b100');
    expect(domBlocks()[0]).toBe('b82');
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(0);

    // Экран далеко от прежнего якоря (хвоста): рост ВЫШЕ нового вида
    // компенсируется, рост между ним и хвостом экран не трогает.
    layout.extraOf.set('b90', 300);
    resize();
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(0);
    layout.extraOf.set('b110', 200);
    resize();
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(0);
  });

  it('строки нет в ленте — false, окно на месте', () => {
    mounted(300);
    const onReady = vi.fn();
    let revealed = true;
    act(() => {
      revealed = probe.window!.reveal('nope', onReady);
    });
    expect(revealed).toBe(false);
    expect(onReady).not.toHaveBeenCalled();
    expect(domBlocks()).toEqual(ids(274, 300));
  });
});

describe('useFeedWindow — восстановление места (restore)', () => {
  it('строка уже в окне: onReady исполняет следующий проход геометрии хозяина, не сам вызов', () => {
    // Порядок внутри коммита задан деревом: layout-эффект якоря (ребёнок
    // провайдера прокрутки) идёт раньше эффекта провайдера, а тот при первых
    // данных прыгает «в конец». Прокрутка, поставленная в эффекте якоря,
    // затиралась открытием вниз — восстановление отложено до прохода хозяина.
    const { renderBlocks } = mounted(300);
    const onReady = vi.fn();
    let restored = false;
    act(() => {
      restored = probe.window!.restore('b285', onReady);
      expect(onReady).not.toHaveBeenCalled();
    });
    expect(restored).toBe(true);
    expect(onReady).not.toHaveBeenCalled();
    // Хозяин закоммитился (в хосте это тот же коммит, что и вызов) — исполнено.
    renderBlocks(blocksOf(...ids(0, 300)));
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady.mock.calls[0]![0].dataset.messageId).toBe('b285');
    expect(domBlocks()).toEqual(ids(274, 300)); // окно не двигалось
  });

  it('цель вне окна: окно переставлено, onReady — смонтированной строкой', () => {
    mounted(300);
    const onReady = vi.fn();
    let restored = false;
    act(() => {
      restored = probe.window!.restore('b100', onReady);
    });
    expect(restored).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady.mock.calls[0]![0].dataset.messageId).toBe('b100');
    expect(domBlocks()[0]).toBe('b82'); // windowAroundBlock — с запасом
  });

  it('сообщения в ленте нет — false, ничего не исполнено', () => {
    mounted(300);
    const onReady = vi.fn();
    let restored = true;
    act(() => {
      restored = probe.window!.restore('nope', onReady);
    });
    expect(restored).toBe(false);
    expect(onReady).not.toHaveBeenCalled();
    expect(domBlocks()).toEqual(ids(274, 300));
  });
});

describe('useFeedWindow — дотяжка окна до цели перелёта (mountAround)', () => {
  it('окно — вокруг блока цели, прокрутку не трогает; блок уже в окне — на месте', () => {
    const { layout } = mounted(300);
    expect(probe.window!.mountAround('b100')).toBe(true);
    expect(domBlocks()[0]).toBe('b82');
    expect(layout.scrollTop).toBe(0);
    expect(probe.window!.mountAround('b85')).toBe(true);
    expect(domBlocks()[0]).toBe('b82');
    expect(probe.window!.mountAround('nope')).toBe(false);
  });
});

describe('useFeedWindow — пересборка серий', () => {
  it('блок якоря слился с соседним: ряд ищется по id сообщения, лента на месте', () => {
    const layout = new FeedLayout();
    const merged: FeedBlock = {
      key: 'B1',
      messageIds: ['b1', 'b2', 'b3'],
      node: ['b1', 'b2', 'b3'].map((id) => <div key={id} data-message-id={id} />),
    };
    const tail = ids(0, 30).map((id) => `f${id.slice(1)}`);
    const feed = mountFeed(layout, [...blocksOf('b0', 'b1', 'b2', 'b3'), ...blocksOf(...tail)]);
    feed.scrollTo(atBlock(2, 5));
    feed.renderBlocks([block('b0'), merged, ...blocksOf(...tail)]);
    expect(layout.scrollTop).toBe(atBlock(2, 5));
    expect(layout.screenTop('[data-message-id="b2"]')).toBe(5);
    // Окно держит свои блоки: слияние не тянет за собой хвост списка.
    expect(domBlocks()).toEqual(['b0', 'B1', ...tail.slice(0, 27)]);
  });

  it('ключи блоков сместились (слияние серий, сдвиг частей догрузкой): память высот не копит устаревшие ключи', () => {
    const layout = new FeedLayout();
    const before = ids(0, 30);
    const feed = mountFeed(layout, blocksOf(...before));
    const memory = heightMemory(layout.scope);
    expect(memory.measured.size).toBeGreaterThan(0);
    expect(memory.estimated.size).toBeGreaterThan(0);

    // Догрузка внутрь серии: те же блоки ленты под новыми ключами.
    const after = before.map((id) => `p1-${id}`);
    feed.renderBlocks(blocksOf(...after));
    const live = new Set(after);
    const stale = [...memory.measured.keys(), ...memory.estimated.keys()].filter(
      (key) => !live.has(key),
    );
    expect(stale).toEqual([]);
    // Новый список живёт той же памятью: измерения идут дальше.
    expect(memory.measured.size).toBeGreaterThan(0);
    expect([...memory.measured.keys()].every((key) => live.has(key))).toBe(true);
  });
});

describe('useFeedWindow — цель перелёта и следование окна (#1134)', () => {
  it('scrollTarget: скрытый блок — по таблице, отрисованный — по живой строке', () => {
    mounted(300); // окно — хвост [274, 300), прокрутка 0
    const api = probe.window!;
    // b100 скрыт над окном: верх по таблице, с отступом.
    expect(api.scrollTarget('b100', { align: 'start', margin: 48 })).toBe(atBlock(100) - 48);
    // Отрисованная строка: та же точка по живой геометрии.
    expect(api.scrollTarget('b285', { align: 'start' })).toBe(atBlock(285));
    expect(api.scrollTarget('b285', { align: 'center' })).toBe(atBlock(285) - (600 - 40) / 2);
    // У низа — кламп к потолку прокрутки; чужого сообщения в ленте нет.
    expect(api.scrollTarget('b299', { align: 'center' })).toBe(15656 - 600);
    expect(api.scrollTarget('nope', { align: 'start' })).toBeNull();
  });

  it('afterScroll: программный скролл — окно следует за экраном тем же кадром', () => {
    const { layout, viewport } = mounted(300);
    act(() => {
      viewport.scrollTop = atBlock(100, 20);
      probe.window!.afterScroll();
    });
    expect(domBlocks()).toEqual(ids(82, 129));
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(20);
  });
});
