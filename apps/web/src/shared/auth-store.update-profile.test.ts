// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from './auth-store.js';
import { resetPreloadedAvatars } from './ui/avatar-preload.js';

/** Точечное обновление карточки вошедшего (#923) и прогрев аватара в auth-store (#1299). */
afterEach(() => {
  vi.unstubAllGlobals();
  resetPreloadedAvatars();
  useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
});

function stubImageRecorder(): string[] {
  const srcs: string[] = [];
  class MockImage {
    decoding = '';
    set src(value: string) {
      srcs.push(value);
    }
  }
  vi.stubGlobal('Image', MockImage);
  return srcs;
}

function jsonResponse(payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('auth-store.updateProfile (#923, #1299)', () => {
  it('меняет displayName вошедшего', () => {
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'u1', email: 'u1@nodus.by', displayName: 'Иванов Иван', permissions: [] },
    });
    useAuthStore.getState().updateProfile({ displayName: 'Иванов Пётр' });
    expect(useAuthStore.getState().user?.displayName).toBe('Иванов Пётр');
  });

  it('анонимному не создаёт пользователя', () => {
    useAuthStore.setState({ status: 'anonymous', user: null });
    useAuthStore.getState().updateProfile({ displayName: 'Кто-то' });
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('updateProfile с avatarUrl прогревает фото в кэше браузера (#1299)', () => {
    const srcs = stubImageRecorder();
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'u1', email: 'u1@nodus.by', displayName: 'Иванов Иван', permissions: [] },
    });
    useAuthStore.getState().updateProfile({ avatarUrl: '/api/v1/files/f1/content?sig=a' });
    expect(useAuthStore.getState().user?.avatarUrl).toBe('/api/v1/files/f1/content?sig=a');
    expect(srcs).toEqual(['/api/v1/files/f1/content?sig=a']);
  });

  it('login, bootstrap и logout прогревают и сбрасывают кэш аватара (#1299)', async () => {
    const srcs = stubImageRecorder();
    const avatarUrl = '/api/v1/files/f-me/content?sig=ok';
    const me = {
      id: 'u1',
      email: 'u1@nodus.by',
      displayName: 'Иванов Иван',
      permissions: [],
      avatarUrl,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/auth/login') || url.endsWith('/auth/refresh')) {
          return jsonResponse({ accessToken: 'tok', expiresIn: 900, userId: 'u1' });
        }
        if (url.endsWith('/auth/me')) return jsonResponse(me);
        return new Response(null, { status: 204 });
      }),
    );

    await useAuthStore.getState().login('u1@nodus.by', 'Secret!123456');
    expect(srcs).toEqual([avatarUrl]);

    // logout сбрасывает набор прогретых URL, поэтому следующий bootstrap прогревает его заново.
    await useAuthStore.getState().logout();
    useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
    await useAuthStore.getState().bootstrap();
    expect(srcs).toEqual([avatarUrl, avatarUrl]);
  });
});
