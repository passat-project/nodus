// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isPushImmediateReadActive,
  isUserActive,
  resetAttentionForTests,
  startAttentionTracking,
} from './attention-store.js';
import { consumePushOpenMarker, PUSH_OPEN_QUERY_PARAM } from './push-open-marker.js';

describe('consumePushOpenMarker (#1837)', () => {
  beforeEach(() => {
    resetAttentionForTests({ lastInputAt: 0, focused: false });
  });

  afterEach(() => {
    resetAttentionForTests();
    vi.restoreAllMocks();
  });

  it('удаляет nodus_push_open=1, сохраняет остальные параметры/hash и включает userActive', () => {
    const replaceState = vi.fn();
    const fakeLocation = {
      pathname: '/chat/c-1',
      search: `?thread=t-1&${PUSH_OPEN_QUERY_PARAM}=1&tab=projects`,
      hash: '#anchor',
    } as Location;
    const fakeHistory = { state: { idx: 1 }, replaceState } as unknown as History;

    expect(consumePushOpenMarker(fakeLocation, fakeHistory)).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(
      { idx: 1 },
      '',
      '/chat/c-1?thread=t-1&tab=projects#anchor',
    );
    expect(isUserActive()).toBe(true);
    expect(isPushImmediateReadActive()).toBe(true);
  });

  it('без маркера или при неверном значении — no-op, активность не включается', () => {
    const replaceState = vi.fn();
    const fakeHistory = { state: null, replaceState } as unknown as History;

    expect(
      consumePushOpenMarker(
        { pathname: '/chat/c-1', search: '?thread=t-1', hash: '' } as Location,
        fakeHistory,
      ),
    ).toBe(false);
    expect(
      consumePushOpenMarker(
        { pathname: '/chat/c-1', search: `?${PUSH_OPEN_QUERY_PARAM}=0`, hash: '' } as Location,
        fakeHistory,
      ),
    ).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
    expect(isUserActive()).toBe(false);
  });

  it('после потребления маркера startAttentionTracking сохраняет активность на десктопе', () => {
    const replaceState = vi.fn();
    consumePushOpenMarker(
      { pathname: '/chat/c-1', search: `?${PUSH_OPEN_QUERY_PARAM}=1`, hash: '' } as Location,
      { state: null, replaceState } as unknown as History,
    );
    const stop = startAttentionTracking({ syncFromDom: true });
    expect(isUserActive()).toBe(true);
    stop();
  });
});
