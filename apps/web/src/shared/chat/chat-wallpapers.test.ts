// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { chatPrefsEnvelopeSchema } from '../lib/persist-zod.js';
import { useChatPrefs } from './chat-prefs.js';
import {
  isSafeCustomWallpaperUrl,
  MAX_CUSTOM_WALLPAPER_DATA_URL_LEN,
  resolveChatWallpaper,
} from './chat-wallpapers.js';

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  useChatPrefs.setState({ align: 'one', wallpaperId: 'default', customPhotoUrl: null });
  localStorage.clear();
});

describe('chat-wallpapers и useChatPrefs (#1652)', () => {
  it('resolveChatWallpaper возвращает default для стандарта и custom без загруженного фото', () => {
    expect(resolveChatWallpaper('default', null)).toEqual({ kind: 'default' });
    expect(resolveChatWallpaper('custom', null)).toEqual({ kind: 'default' });
  });

  it('resolveChatWallpaper возвращает URL пейзажа и data URL пользовательской картинки', () => {
    expect(resolveChatWallpaper('alpine-meadow', null)).toEqual({
      kind: 'photo',
      photoUrl: '/themes/alpine-meadow.webp',
    });
    expect(resolveChatWallpaper('custom', 'data:image/webp;base64,AAA')).toEqual({
      kind: 'photo',
      photoUrl: 'data:image/webp;base64,AAA',
    });
  });

  it('отклоняет data:image/svg+xml, CSS url()-инъекции и превышение лимита длины', () => {
    const svgPayload = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
    const cssInjection = 'data:image/webp;base64,AAA"),url("https://attacker.example/beacon';
    const oversized = `data:image/webp;base64,${'A'.repeat(MAX_CUSTOM_WALLPAPER_DATA_URL_LEN)}`;

    expect(isSafeCustomWallpaperUrl(svgPayload)).toBe(false);
    expect(isSafeCustomWallpaperUrl(cssInjection)).toBe(false);
    expect(isSafeCustomWallpaperUrl(oversized)).toBe(false);
    expect(isSafeCustomWallpaperUrl('data:image/jpeg;base64,QUJDRA==')).toBe(true);

    expect(resolveChatWallpaper('custom', svgPayload)).toEqual({ kind: 'default' });
    expect(resolveChatWallpaper('custom', cssInjection)).toEqual({ kind: 'default' });

    const parsed = chatPrefsEnvelopeSchema.parse({
      align: 'one',
      wallpaperId: 'custom',
      customPhotoUrl: cssInjection,
    });
    expect(parsed.customPhotoUrl).toBeNull();
  });

  it('useChatPrefs сохраняет выбор фона, кастомного фото и откатывается на default при удалении', () => {
    useChatPrefs.getState().setWallpaper('white-dunes');
    expect(useChatPrefs.getState().wallpaperId).toBe('white-dunes');

    useChatPrefs.getState().setCustomPhoto('data:image/jpeg;base64,BBB');
    expect(useChatPrefs.getState().wallpaperId).toBe('custom');
    expect(useChatPrefs.getState().customPhotoUrl).toBe('data:image/jpeg;base64,BBB');

    useChatPrefs.getState().clearCustomPhoto();
    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
  });

  it('откатывает состояние при QuotaExceededError в localStorage, не ломая дальнейшие клики', () => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't-quota',
      user: {
        id: '33333333-3333-4333-8333-333333333333',
        email: 'q@nodus.by',
        displayName: 'Пользователь Q',
        permissions: [],
      },
    });
    useChatPrefs.getState().setWallpaper('alpine-meadow');
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });

    expect(() => useChatPrefs.getState().setCustomPhoto('data:image/webp;base64,QUJD')).toThrow();
    expect(setItemSpy).toHaveBeenCalled();
    expect(useChatPrefs.getState().wallpaperId).toBe('alpine-meadow');
    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();

    // Последующие изменения продолжают работать без ошибки.
    useChatPrefs.getState().setWallpaper('white-dunes');
    expect(useChatPrefs.getState().wallpaperId).toBe('white-dunes');
  });
});
