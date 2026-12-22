import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { rememberPopupTarget, resetPopupTargets, takePopupTarget } from './popup-targets.js';

const USER_ID = 'u-1';

const target = (n: number) => ({
  userId: USER_ID,
  conversationId: 'c',
  threadRootId: null,
  messageId: `m-${n}`,
  seq: n,
});

describe('реестр целей попапов (#1077, W15-10)', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { id: USER_ID } as never, status: 'authenticated' });
  });

  afterEach(() => {
    resetPopupTargets();
    useAuthStore.setState({ user: null, status: 'unauthenticated' });
  });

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

  it('fail-closed: без активной сессии цель не сохраняется и не выдаётся', () => {
    useAuthStore.setState({ user: null, status: 'unauthenticated' });
    rememberPopupTarget('p-anon', {
      conversationId: 'c',
      threadRootId: null,
      messageId: 'm-1',
      seq: 1,
    });
    expect(takePopupTarget('p-anon')).toBeUndefined();

    useAuthStore.setState({ user: { id: USER_ID } as never, status: 'authenticated' });
    rememberPopupTarget('p-owned', target(5));
    useAuthStore.setState({ user: null, status: 'unauthenticated' });
    expect(takePopupTarget('p-owned')).toBeUndefined();
  });
});
