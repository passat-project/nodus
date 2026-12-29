import { beforeEach, describe, expect, it } from 'vitest';

import {
  bumpCommentsOnce,
  displayedComments,
  resetCommentsLive,
  useCommentsLive,
} from './comments-live.js';

const display = (id: string, base: number) =>
  displayedComments(useCommentsLive.getState(), { id, commentsCount: base });

describe('живой счётчик комментариев (#252, #2028)', () => {
  beforeEach(() => resetCommentsLive());

  it('+1 сразу по сообщению, повторная доставка не удваивает', () => {
    bumpCommentsOnce('t1', 'sent:m1', 1);
    bumpCommentsOnce('t1', 'sent:m1', 1);
    expect(display('t1', 3)).toBe(4);
  });

  it('точное значение сервера снимает дельту; следующее сообщение — от него', () => {
    bumpCommentsOnce('t2', 'sent:m2', 1);
    useCommentsLive.getState().setExact('t2', 10);
    expect(display('t2', 3)).toBe(10);
    bumpCommentsOnce('t2', 'sent:m3', 1);
    bumpCommentsOnce('t2', 'deleted:m3', -1);
    bumpCommentsOnce('t2', 'deleted:m3', -1);
    expect(display('t2', 3)).toBe(10);
  });

  it('resetCommentsLive очищает словари и позволяет повторно учесть ключ в новой сессии', () => {
    bumpCommentsOnce('t3', 'sent:m9', 1);
    expect(display('t3', 0)).toBe(1);
    resetCommentsLive();
    expect(display('t3', 0)).toBe(0);
    bumpCommentsOnce('t3', 'sent:m9', 1);
    expect(display('t3', 0)).toBe(1);
  });
});
