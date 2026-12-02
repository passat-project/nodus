// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { resetAttentionForTests } from '../attention/attention-store.js';
import { FeedLayout, GAP, ROW_H } from './feed-layout.js';
import { blocksOf, ids, mountFeed, probe, resetFeed } from './feed-window.fixture.js';
import type { FeedBlock } from './use-feed-window.js';

/**
 * Регрессии живой проверки на Chromium 156 (песочница :4173, #1133): дефекты,
 * которых стенд до правки не видел. Каждый найден трассой прокрутки при
 * открытии беседы с непрочитанными и уезжал бы на прод.
 */

/** Шаг блока (ряд + зазор) и шапка колонки над первым блоком. */
const STEP = ROW_H + GAP;
const HEADER = 20 + GAP;
const atBlock = (index: number, screen = 0): number => HEADER + index * STEP - screen;
const domBlocks = (): (string | null)[] =>
  [...document.querySelectorAll('[data-feed-block]')].map((el) =>
    el.getAttribute('data-feed-block'),
  );
const spacerHeight = (edge: 'top' | 'bottom'): number =>
  Number.parseFloat(
    (document.querySelector(`[data-feed-spacer="${edge}"]`) as HTMLElement).style.height,
  );

afterEach(resetFeed);

describe('useFeedWindow — регрессии живой проверки (Chromium 156, #1133)', () => {
  it('блоки пересобраны с теми же ключами (рефеч, выделение): окно стоит, якорь не потерян', () => {
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    feed.scrollTo(atBlock(100, 20));
    // Новый массив блоков — те же ключи, другие узлы (плашшка непрочитанных,
    // выделение, рефеч ленты). Было: сверка по идентичности массива стирала
    // окно целиком — все блоки размонтировались кадром, таблица и якорь в ноль.
    feed.renderBlocks(blocksOf(...ids(0, 300)));
    expect(domBlocks()).toEqual(ids(82, 129));
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(20);
    // Якорь жив: следующая догрузка компенсируется, читатель на месте.
    const page = ids(0, 40).map((id) => `p${id.slice(1)}`);
    feed.renderBlocks([...blocksOf(...page), ...blocksOf(...ids(0, 300))]);
    expect(layout.scrollTop).toBe(atBlock(100, 20) + 40 * STEP);
    expect(layout.screenTop('[data-message-id="b100"]')).toBe(20);
  });

  it('перестановка окна не проваливает высоту прокрутки: распорка встаёт тем же коммитом, что и блоки', () => {
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    const height = feed.viewport.scrollHeight;
    // Читатель у самого низа: стартовое окно сжимается вокруг экрана.
    // Было: убранные блоки пропадали из DOM на кадр раньше распорки — чужой
    // читатель геометрии заставлял браузер считать раскладку с провалившейся
    // высотой, и scrollTop обрезался до нового потолка (5 548 → 1 188).
    feed.scrollTo(height - layout.viewportHeight);
    // Окно вокруг экрана — десятки блоков, не сотни.
    expect(domBlocks().length).toBeGreaterThan(0);
    expect(domBlocks().length).toBeLessThan(60);
    expect(feed.viewport.scrollHeight).toBe(height);
    expect(layout.scrollTop).toBe(height - layout.viewportHeight);
  });

  it('зазор колонки — из раскладки: масштаб интерфейса меняет rem (gap-3 — это 15 px, не 12)', () => {
    // Хост передал 12, в колонке — 15 (масштаб 1.25): 23 скрытых блока
    // промахивались на 69 px — высота прокрутки «дышала» при перестановке.
    const layout = new FeedLayout(15, undefined, 12);
    mountFeed(layout, blocksOf(...ids(0, 300)));
    expect(spacerHeight('top')).toBe(274 * (ROW_H + 15) - 15);
    const bottom = document.querySelector('[data-feed-spacer="bottom"]') as HTMLElement;
    expect(bottom.style.marginTop).toBe('-15px');
  });

  it('стартовый хвост — по оценке высоты: закрыть экран с запасом, а не 150 блоков', () => {
    // Константный хвост в 150 блоков (~450 сообщений) держал главный поток
    // 1,4 с на каждом переключении бесед с догруженной историей (трасса).
    mountFeed(new FeedLayout(GAP, 'stand-tail'), blocksOf(...ids(0, 300)));
    expect(domBlocks()).toHaveLength(Math.ceil((600 + 900) / 64) + 2);
    // Повторное открытие той же ленты: высоты измерены (ряд 40 px) — хвост
    // считается по ним, ровно столько, чтобы закрыть экран с запасом.
    resetFeed();
    mountFeed(new FeedLayout(GAP, 'stand-tail'), blocksOf(...ids(0, 300)), undefined, true);
    expect(domBlocks()).toHaveLength(Math.ceil(1500 / ROW_H) + 2);
    expect(spacerHeight('top')).toBe((300 - (Math.ceil(1500 / ROW_H) + 2)) * STEP - GAP);
  });

  it('вьюпорт ниже верха страницы: шапка колонки — от края вьюпорта, не страницы', () => {
    // Rect элементов приходит в координатах СТРАНИЦЫ; шапка колонки мерялась
    // без вычета верха вьюпорта (150 px шапки приложения) — окно ставилось
    // выше экрана, цель перелёта уезжала вверх на эту высоту. На стенде
    // вьюпорт стоял в нуле — дефект был невидим.
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 300)));
    feed.scrollTo(atBlock(100, 20));
    expect(domBlocks()).toEqual(ids(82, 129));
    // Скрытый блок: цель только по таблице высот и шапке.
    expect(probe.window!.scrollTarget('b60', { align: 'start' })).toBe(atBlock(60));
    // Отрисованная строка — та же точка по живой геометрии.
    expect(probe.window!.scrollTarget('b100', { align: 'start' })).toBe(atBlock(100));
  });

  it('читатель у начала истории: догрузка со слиянием первой серии держит его строку', () => {
    // Якорь у начала списка брался «по таблице» без сообщения; серия первой
    // строки сливалась с догруженной — ключ блока исчезал, якорь терялся, и
    // читатель оказывался на страницу выше (трасса открытия с непрочитанными).
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 30)));
    feed.scrollTo(0); // над первым блоком видна шапка колонки
    const page = ids(0, 39).map((id) => `p${id.slice(1)}`);
    const merged: FeedBlock = {
      key: 'M',
      messageIds: ['p39', 'b0'],
      node: ['p39', 'b0'].map((id) => <div key={id} data-message-id={id} />),
    };
    feed.renderBlocks([...blocksOf(...page), merged, ...blocksOf(...ids(1, 30))]);
    // Коммит: строка читателя на месте — сдвиг ровно на высоту страницы по
    // таблице (окно держит прежние блоки, страница — в распорке).
    expect(layout.screenTop('[data-message-id="b0"]')).toBe(HEADER);
    expect(layout.scrollTop).toBeGreaterThan(39 * STEP);
    // Проход окна за страницей: вошедшие блоки измерены, поправка оценки
    // компенсирована — читатель всё там же.
    feed.settle();
    expect(layout.screenTop('[data-message-id="b0"]')).toBe(HEADER);
    expect(domBlocks()[0]?.startsWith('p')).toBe(true);
    // К началу истории и обратно к строке читателя: скрытые блоки измерены
    // по пути, строка ровно где в полной ленте.
    feed.scrollTo(0);
    expect(layout.scrollTop).toBe(0);
    expect(layout.screenTop('[data-message-id="p0"]')).toBe(HEADER);
    feed.scrollTo(HEADER + 40 * STEP);
    expect(layout.screenTop('[data-message-id="b0"]')).toBe(0);
  });

  it('читатель у начала под декоративным DayChip без messageIds: догрузка в тот же день держит первую строку', () => {
    // Отдельный блок DayChip стоит перед первой серией и не несёт messageIds.
    // При догрузке старых сообщений того же дня ключ `day:b0` исчезает —
    // якорь обязан держаться за первое реальное сообщение `b0`, а не за чип.
    const layout = new FeedLayout();
    const dayBefore: FeedBlock = {
      key: 'day:b0',
      day: 'Сегодня',
      node: <div data-day-chip="Сегодня" />,
    };
    const feed = mountFeed(layout, [dayBefore, ...blocksOf(...ids(0, 30))]);
    feed.scrollTo(0);
    const beforeTop = layout.screenTop('[data-message-id="b0"]');

    const page = ids(0, 30).map((id) => `p${id.slice(1)}`);
    const dayAfter: FeedBlock = {
      key: 'day:p0',
      day: 'Сегодня',
      node: <div data-day-chip="Сегодня" />,
    };
    feed.renderBlocks([dayAfter, ...blocksOf(...page), ...blocksOf(...ids(0, 30))]);
    expect(layout.scrollTop).toBeGreaterThan(25 * STEP);
    expect(layout.screenTop('[data-message-id="b0"]')).toBe(beforeTop);
  });

  it('читатель у низа: обрезка старых блоков сверху при рефече не даёт двойной сдвиг вверх (#1181)', () => {
    // Рефеч окна limit=100 после правки/входящего сдвигает верхнюю границу
    // кэша: верхняя распорка сжимается, браузер усекает scrollTop к новому
    // максимуму ДО sync(). Без учёта усечения applyScrollShift вычитал
    // отрицательный shift вторично и отбрасывал ленту на несколько сообщений вверх.
    resetAttentionForTests();
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 100)), undefined, false, true);
    feed.scrollTo(feed.viewport.scrollHeight - layout.viewportHeight);
    expect(feed.viewport.scrollHeight - layout.scrollTop - layout.viewportHeight).toBe(0);

    // 5 самых старых блоков выпали из 100-сообщенного окна при рефече.
    feed.renderBlocks(blocksOf(...ids(5, 100)));
    const gapAfterTrim = feed.viewport.scrollHeight - layout.scrollTop - layout.viewportHeight;
    expect(gapAfterTrim).toBe(0);

    // Одновременная обрезка 3 старых блоков сверху и приход нового блока снизу:
    // читатель у низа остаётся на дне, новое сообщение сразу видно.
    feed.renderBlocks([...blocksOf(...ids(8, 100)), ...blocksOf('b100')]);
    const gapAfterBoth = feed.viewport.scrollHeight - layout.scrollTop - layout.viewportHeight;
    expect(gapAfterBoth).toBe(0);

    // Фоновая вкладка (без внимания): обрезка верха + новое сообщение снизу
    // держат прежний якорь на месте, новое сообщение остаётся под сгибом.
    resetAttentionForTests({ focused: false });
    feed.renderBlocks([...blocksOf(...ids(11, 100)), ...blocksOf('b100', 'b101')]);
    const gapInBackground = feed.viewport.scrollHeight - layout.scrollTop - layout.viewportHeight;
    expect(gapInBackground).toBe(STEP);
  });

  it('читатель чуть выше низа (без pinBottom): обрезка сверху сильнее зазора не отбрасывает вдвойне (#1181)', () => {
    const layout = new FeedLayout();
    const feed = mountFeed(layout, blocksOf(...ids(0, 100)), undefined, false, false);
    const maxBefore = feed.viewport.scrollHeight - layout.viewportHeight;
    // Стоим на 50 px выше низа: обрезка 5 блоков (~260 px) заставит браузер
    // усечь scrollTop до нового максимума (на 210 px), а не оставить на месте.
    feed.scrollTo(maxBefore - 50);
    const anchorTopBefore = layout.screenTop('[data-message-id="b95"]');

    feed.renderBlocks(blocksOf(...ids(5, 100)));
    const gapAfter = feed.viewport.scrollHeight - layout.scrollTop - layout.viewportHeight;
    expect(gapAfter).toBe(50);
    expect(layout.screenTop('[data-message-id="b95"]')).toBe(anchorTopBefore);
  });
});
