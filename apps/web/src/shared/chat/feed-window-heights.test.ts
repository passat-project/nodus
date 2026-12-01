import { beforeEach, describe, expect, it } from 'vitest';

import {
  heightMemory,
  peekHeightMemory,
  pruneHeightMemory,
  resetHeightMemory,
} from './feed-window-heights.js';

/**
 * Память высот окна ленты (#1134): ключ блока меняется, когда серия сливается
 * с догруженной либо сдвигаются части длинной серии (message-run-parts.ts) —
 * по смене списка устаревшие ключи вычищаются, а не копятся без предела.
 */

beforeEach(resetHeightMemory);

describe('pruneHeightMemory — память высот не копит устаревшие ключи', () => {
  it('по смене списка вычищает измерения и оценки ключей, которых в ленте больше нет; живые — целы', () => {
    const memory = heightMemory('feed:1');
    memory.measured.set('a', 100);
    memory.measured.set('b', 200);
    memory.estimated.set('a', 64);
    memory.estimated.set('c', 64);

    pruneHeightMemory('feed:1', ['b', 'c', 'd']);

    expect([...memory.measured]).toEqual([['b', 200]]);
    expect([...memory.estimated]).toEqual([['c', 64]]);
  });

  it('памяти ленты нет — ничего не делает и память не заводит', () => {
    pruneHeightMemory('feed:none', ['a']);
    expect(peekHeightMemory('feed:none')).toBeUndefined();
  });

  it('новый список с теми же ключами (возврат в ленту) ничего не теряет', () => {
    const memory = heightMemory('feed:2');
    memory.measured.set('a', 100);
    memory.measured.set('b', 200);
    pruneHeightMemory('feed:2', ['a', 'b']);
    pruneHeightMemory('feed:2', ['a', 'b']);
    expect([...memory.measured]).toEqual([
      ['a', 100],
      ['b', 200],
    ]);
  });
});
