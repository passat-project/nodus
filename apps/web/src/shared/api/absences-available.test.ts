import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { absencesAvailable } from './absences-available.js';

const mocked = vi.hoisted(() => ({ absences: false, directory: false }));
vi.mock('./api-mock-config.js', () => ({
  isDomainMocked: (domain: 'absences' | 'directory') => mocked[domain],
}));

describe('доступность модуля отсутствий (#1097)', () => {
  beforeEach(() => {
    mocked.absences = false;
    mocked.directory = false;
    useAuthStore.setState({ user: null } as never);
  });

  it('модуль включён в /auth/me — вкладка доступна', () => {
    useAuthStore.setState({ user: { modules: ['absences'] } } as never);
    expect(absencesAvailable()).toBe(true);
  });

  it('модуля нет — вкладки нет', () => {
    useAuthStore.setState({ user: { modules: ['directory'] } } as never);
    expect(absencesAvailable()).toBe(false);
  });

  it('оба домена на моках — доступно; только сотрудники — нет', () => {
    mocked.absences = true;
    mocked.directory = true;
    expect(absencesAvailable()).toBe(true);
    mocked.absences = false;
    expect(absencesAvailable()).toBe(false);
  });
});
