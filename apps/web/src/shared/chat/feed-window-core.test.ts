import { describe, expect, it } from 'vitest';

import {
  blockHeight,
  buildOffsets,
  bottomSpacerHeight,
  EMPTY_RANGE,
  pruneToKeys,
  remapRange,
  tailRange,
  topSpacerHeight,
  visibleRange,
  windowAround,
  windowAroundBlock,
  windowSlack,
} from './feed-window-core.js';

/** Лента из четырёх блоков; зазор 10. */
const GAP = 10;
const HEIGHTS = [100, 50, 200, 80];
const offsets = (): Float64Array => buildOffsets(HEIGHTS, GAP);
const KEYS = ['a', 'b', 'c', 'd'];

describe('buildOffsets — суммы высот', () => {
  it('offsets[i] — верх блока i, offsets[n] — низ последнего плюс зазор', () => {
    expect([...offsets()]).toEqual([0, 110, 170, 380, 470]);
    expect(blockHeight(offsets(), GAP, 2)).toBe(200);
  });

  it('отрицательная высота считается нулём; пустой список — один нуль', () => {
    expect([...buildOffsets([100, -5], GAP)]).toEqual([0, 110, 120]);
    expect([...buildOffsets([], GAP)]).toEqual([0]);
  });
});

describe('распорки — геометрия окна равна геометрии полной ленты', () => {
  it('верхняя: место скрытых [0, start) с зазорами между ними', () => {
    const table = offsets();
    expect(topSpacerHeight(table, 0, GAP)).toBe(0);
    expect(topSpacerHeight(table, 2, GAP)).toBe(160);
    expect(topSpacerHeight(table, 4, GAP)).toBe(460);
  });

  it('нижняя: место скрытых [end, n) с зазорами между ними', () => {
    const table = offsets();
    expect(bottomSpacerHeight(table, 4, GAP)).toBe(0);
    expect(bottomSpacerHeight(table, 2, GAP)).toBe(290);
    expect(bottomSpacerHeight(table, 0, GAP)).toBe(460);
  });

  it('отрисованный блок стоит в колонке окна там же, где в полной ленте', () => {
    const table = offsets();
    for (let start = 0; start < 4; start++) {
      for (let end = start + 1; end <= 4; end++) {
        const top = topSpacerHeight(table, start, GAP);
        for (let i = start; i < end; i++) {
          // Распорка (с нулевым отступом −gap, если пуста), зазор, блоки до i.
          const columnTop =
            top + (top > 0 ? 0 : -GAP) + GAP + (table[i] ?? 0) - (table[start] ?? 0);
          expect(columnTop).toBe(table[i] ?? 0);
        }
      }
    }
  });
});

describe('visibleRange — блоки, пересекающие экран', () => {
  it('частично видимые блоки входят: по низу сверху, по верху снизу', () => {
    const table = offsets();
    expect(visibleRange(table, GAP, 0, 100)).toEqual({ start: 0, end: 1 });
    expect(visibleRange(table, GAP, 100, 100)).toEqual({ start: 1, end: 3 });
    expect(visibleRange(table, GAP, 105, 500)).toEqual({ start: 1, end: 4 });
  });

  it('пустой список — {0, 0}; экран за пределами списка — {n, n}', () => {
    expect(visibleRange(buildOffsets([], GAP), GAP, 0, 100)).toEqual(EMPTY_RANGE);
    expect(visibleRange(offsets(), GAP, 470, 100)).toEqual({ start: 4, end: 4 });
  });
});

describe('окно с запасом', () => {
  it('windowAround — экран плюс запас с обеих сторон, в пределах списка', () => {
    const table = offsets();
    expect(windowAround(table, GAP, 200, 100, 50)).toEqual({ start: 1, end: 3 });
    expect(windowAround(table, GAP, 0, 100, 50)).toEqual({ start: 0, end: 2 });
    expect(windowAround(table, GAP, 400, 100, 50)).toEqual({ start: 2, end: 4 });
  });

  it('windowAroundBlock — вокруг блока цели; индекс режется по списку', () => {
    const table = offsets();
    expect(windowAroundBlock(table, GAP, 1, 100)).toEqual({ start: 0, end: 3 });
    expect(windowAroundBlock(table, GAP, -5, 100)).toEqual({ start: 0, end: 3 });
    expect(windowAroundBlock(table, GAP, 99, 100)).toEqual({ start: 2, end: 4 });
    expect(windowAroundBlock(buildOffsets([], GAP), GAP, 0, 100)).toEqual(EMPTY_RANGE);
  });

  it('tailRange — последние count блоков; больше списка — весь список', () => {
    expect(tailRange(2, 5)).toEqual({ start: 3, end: 5 });
    expect(tailRange(10, 3)).toEqual({ start: 0, end: 3 });
    expect(tailRange(2, 0)).toEqual(EMPTY_RANGE);
  });

  it('windowSlack — запас отрисованного за краями экрана', () => {
    expect(windowSlack(offsets(), { start: 1, end: 3 }, { start: 2, end: 3 })).toEqual({
      top: 60, // высота блока «b» (50) плюс зазор
      bottom: 0,
    });
  });
});

describe('remapRange — окно на новом списке блоков', () => {
  const none = (): undefined => undefined;
  /** Серии «b» и «c» слились в блок «B». */
  const merged = (key: string): string | undefined =>
    key === 'b' || key === 'c' ? 'B' : undefined;
  const reading = { tailCount: 150, followTail: false };
  const atBottom = { tailCount: 150, followTail: true };

  it('догрузка сверху: окно держит те же блоки, новые остаются за окном', () => {
    expect(remapRange({ start: 2, end: 4 }, KEYS, ['x', 'y', ...KEYS], none, reading)).toEqual({
      start: 4,
      end: 6,
    });
  });

  it('окно в середине списка: входящие снизу остаются за окном', () => {
    expect(remapRange({ start: 1, end: 3 }, KEYS, [...KEYS, 'e', 'f'], none, reading)).toEqual({
      start: 1,
      end: 3,
    });
  });

  it('читатель у низа: входящие входят сразу, хвост подрезан', () => {
    expect(remapRange({ start: 2, end: 4 }, KEYS, [...KEYS, 'e', 'f'], none, atBottom)).toEqual({
      start: 2,
      end: 6,
    });
    expect(
      remapRange({ start: 2, end: 4 }, KEYS, [...KEYS, 'e', 'f'], none, {
        tailCount: 3,
        followTail: true,
      }),
    ).toEqual({ start: 3, end: 6 });
  });

  it('окно доходило до конца, но читатель У НАЧАЛА короткой ленты: догрузка держит его блоки', () => {
    // Сверка по границе окна принимала такую ленту за «читатель у низа» и
    // переставляла окно к концу — прочь от читателя, на каждой догрузке.
    expect(
      remapRange({ start: 0, end: 2 }, ['a', 'b'], ['x', 'y', 'a', 'b'], none, reading),
    ).toEqual({ start: 2, end: 4 });
  });

  it('граница пропала (серии слились) — её место подсказывает блок сообщения-ключа', () => {
    expect(remapRange({ start: 1, end: 3 }, KEYS, ['a', 'B', 'd'], merged, reading)).toEqual({
      start: 1,
      end: 2,
    });
  });

  it('пропавшая без следа граница — хвост того же размера', () => {
    expect(remapRange({ start: 1, end: 3 }, KEYS, ['a', 'B', 'd'], none, reading)).toEqual({
      start: 1,
      end: 3,
    });
  });

  it('окно во всём коротком списке, читатель у низа — выросший хвост входит целиком', () => {
    expect(remapRange({ start: 0, end: 2 }, ['a', 'b'], ['a', 'b', 'c'], none, atBottom)).toEqual({
      start: 0,
      end: 3,
    });
  });

  it('пустой прошлый список (первые данные) — хвост нового из tailCount блоков', () => {
    expect(
      remapRange(EMPTY_RANGE, [], ['a', 'b', 'c'], none, { tailCount: 2, followTail: true }),
    ).toEqual({ start: 1, end: 3 });
  });
});

describe('pruneToKeys — карты по ключам блоков живут по списку (minor валидатора 2.1)', () => {
  it('записи, чьих ключей нет в живом списке, удаляются; живые остаются', () => {
    const map = new Map([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ]);
    pruneToKeys(map, new Set(['a', 'c']));
    expect([...map.keys()]).toEqual(['a', 'c']);
  });

  it('живой список — Map ключей (keyIndex окна) тоже подходит', () => {
    const map = new Map([
      ['a', () => 1],
      ['b', () => 2],
    ]);
    pruneToKeys(map, new Map([['a', 0]]));
    expect([...map.keys()]).toEqual(['a']);
    expect(map.size).toBe(1);
  });
});
