import { describe, expect, it } from 'vitest';

import { isModuleEnabledFor } from './module-available.js';

describe('isModuleEnabledFor (BIZ-15)', () => {
  it('возвращает true, если флаг модуля присутствует в списке /auth/me.modules', () => {
    expect(isModuleEnabledFor('tasks', 'tasks', ['tasks', 'projects'])).toBe(true);
    expect(isModuleEnabledFor('correspondence', 'letters', ['correspondence'])).toBe(true);
  });

  it('возвращает false, если список модулей задан, но флаг выключен', () => {
    expect(isModuleEnabledFor('chat', 'chat', ['tasks', 'projects'])).toBe(false);
    expect(isModuleEnabledFor('notifications', 'notifications', [])).toBe(false);
  });

  it('сохраняет fail-open (true) при undefined до загрузки профиля/в изолированных тестах', () => {
    expect(isModuleEnabledFor('tasks', 'tasks', undefined)).toBe(true);
  });
});
