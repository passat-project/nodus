import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import * as mockConfig from './api-mock-config.js';
import { kbAvailable, kbAvailableForModules } from './kb-available.js';

/**
 * Юнит-тесты отключаемости модуля «База знаний» по фичефлагу (I10, #1208).
 */
describe('kbAvailable / kbAvailableForModules', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({ user: null });
  });

  it('возвращает true при наличии флага kb в списке модулей пользователя', () => {
    vi.spyOn(mockConfig, 'isDomainMocked').mockReturnValue(false);
    expect(kbAvailableForModules(['tasks', 'kb'])).toBe(true);
    expect(kbAvailableForModules(['tasks', 'projects'])).toBe(false);
    expect(kbAvailableForModules(undefined)).toBe(false);
  });

  it('возвращает true при включённых MSW-моках домена kb', () => {
    vi.spyOn(mockConfig, 'isDomainMocked').mockReturnValue(true);
    expect(kbAvailableForModules([])).toBe(true);
  });

  it('читает модули текущего пользователя из useAuthStore', () => {
    vi.spyOn(mockConfig, 'isDomainMocked').mockReturnValue(false);
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иванов',
        permissions: [],
        modules: ['kb'],
      } as never,
    });
    expect(kbAvailable()).toBe(true);

    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'a@b.by',
        displayName: 'Иванов',
        permissions: [],
        modules: ['tasks'],
      } as never,
    });
    expect(kbAvailable()).toBe(false);
  });
});
