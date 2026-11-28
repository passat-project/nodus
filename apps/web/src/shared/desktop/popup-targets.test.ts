import { afterEach, describe, expect, it } from 'vitest';

import { rememberPopupTarget, resetPopupTargets, takePopupTarget } from './popup-targets.js';

const target = (n: number) => ({
  conversationId: 'c',
  threadRootId: null,
  messageId: `m-${n}`,
  seq: n,
});

describe('реестр целей попапов (#1077)', () => {
  afterEach(() => resetPopupTargets());

  it('цель выдаётся один раз — попап после ответа закрыт', () => {
    rememberPopupTarget('p-1', target(1));

    expect(takePopupTarget('p-1')).toEqual(target(1));
    expect(takePopupTarget('p-1')).toBeUndefined();
  });

  it('повторный показ того же попапа обновляет цель', () => {
    rememberPopupTarget('p-1', target(1));
    rememberPopupTarget('p-1', target(2));

    expect(takePopupTarget('p-1')).toEqual(target(2));
  });

  it('потолок 200 записей: вытесняется самая старая', () => {
    for (let n = 0; n <= 200; n += 1) rememberPopupTarget(`p-${n}`, target(n));

    expect(takePopupTarget('p-0')).toBeUndefined();
    expect(takePopupTarget('p-1')).toEqual(target(1));
    expect(takePopupTarget('p-200')).toEqual(target(200));
  });
});
