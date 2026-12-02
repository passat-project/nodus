// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { HOME_EVENTS } from '@nodus/contracts';

import type { KeyBatcher } from './invalidation-batcher.js';
import { pushHomeKeys } from './home-invalidation.js';

/** Юнит-тесты WS-инвалидации корпоративного дашборда Главной (#1201). */
describe('pushHomeKeys (#1201)', () => {
  it('ставит homeKeys.dashboard() в окно feed при home.dashboard_updated', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;

    const handled = pushHomeKeys(batcher, HOME_EVENTS.DASHBOARD_UPDATED);

    expect(handled).toBe(true);
    expect(push).toHaveBeenCalledWith(['home', 'dashboard'], 'feed');
  });

  it('игнорирует посторонние доменные события', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;

    expect(pushHomeKeys(batcher, 'task.updated')).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
