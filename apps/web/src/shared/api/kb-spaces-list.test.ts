// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDomainMocked: vi.fn(),
  api: vi.fn(),
}));

vi.mock('./api-mock-config.js', () => ({ isDomainMocked: mocks.isDomainMocked }));
vi.mock('../api-client.js', () => ({ api: mocks.api }));

import { useAuthStore } from '../auth-store.js';
import { kbAvailable } from './kb-spaces-list.js';

describe('kbAvailable (#1253)', () => {
  it('возвращает true при мок-домене kb или при включённом модуле kb в /auth/me', () => {
    mocks.isDomainMocked.mockReturnValue(true);
    expect(kbAvailable()).toBe(true);

    mocks.isDomainMocked.mockReturnValue(false);
    useAuthStore.setState({ user: { id: 'u1', modules: ['tasks'] } } as never);
    expect(kbAvailable()).toBe(false);

    useAuthStore.setState({ user: { id: 'u1', modules: ['tasks', 'kb'] } } as never);
    expect(kbAvailable()).toBe(true);
  });
});
