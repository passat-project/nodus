// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { useChatPrefs } from './chat-prefs.js';
import { resolveChatWallpaper } from './chat-wallpapers.js';

afterEach(() => {
  useChatPrefs.setState({ align: 'one', wallpaperId: 'default', customPhotoUrl: null });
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
});
