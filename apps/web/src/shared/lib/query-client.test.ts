// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { ApiError } from '../api-client.js';
import { useProjectCreateStore } from '../projects/project-create-store.js';
import { resetSessionState } from '../session-reset.js';
import { useTypeSettingsStore } from '../ui/type-settings-store.js';
import { shouldRetryQuery } from './query-client.js';

describe('shouldRetryQuery (W16-25)', () => {
  it('не повторяет детерминированные 4xx ошибки и AbortError', () => {
    for (const status of [400, 401, 403, 404, 422, 429]) {
      expect(
        shouldRetryQuery(0, new ApiError('ERR', 'client error', status)),
        `HTTP ${status}`,
      ).toBe(false);
    }
    expect(shouldRetryQuery(0, new DOMException('Aborted', 'AbortError'))).toBe(false);
    const err = new Error('Aborted');
    err.name = 'AbortError';
    expect(shouldRetryQuery(0, err)).toBe(false);
  });

  it('повторяет 5xx и сетевые ошибки ровно один раз', () => {
    expect(shouldRetryQuery(0, new ApiError('INTERNAL', 'server error', 500))).toBe(true);
    expect(shouldRetryQuery(1, new ApiError('INTERNAL', 'server error', 500))).toBe(false);
    expect(shouldRetryQuery(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldRetryQuery(1, new TypeError('Failed to fetch'))).toBe(false);
  });
});

describe('resetSessionState очищает сторы настроек типа и создания проекта (W16-23)', () => {
  it('сбрасывает target в useTypeSettingsStore и prefill в useProjectCreateStore', () => {
    useTypeSettingsStore.getState().openSettings({ kind: 'process-type', id: 'id-1' });
    useProjectCreateStore.getState().open({ clientId: 'client-1' });

    resetSessionState('user-a');

    expect(useTypeSettingsStore.getState().target).toBeNull();
    expect(useProjectCreateStore.getState().prefill).toBeNull();
  });
});
