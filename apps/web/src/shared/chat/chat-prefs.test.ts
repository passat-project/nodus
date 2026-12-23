// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { resetSessionState } from '../session-reset.js';
import { chatPrefsStorageKey, useChatPrefs } from './chat-prefs.js';

const USER_A = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'a@nodus.by',
  displayName: 'Пользователь A',
  permissions: [] as string[],
};
const USER_B = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'b@nodus.by',
  displayName: 'Пользователь B',
  permissions: [] as string[],
};

describe('chat-prefs: изоляция настроек чата и фона на общего ПК (W14-13)', () => {
  beforeEach(() => {
    localStorage.clear();
    useChatPrefs.setState({ align: 'one', wallpaperId: 'default', customPhotoUrl: null });
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('хранит customPhotoUrl в user-scoped ключе, изолирует пользователей и чистит legacy-ключ', () => {
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't1', user: USER_A });
    });
    act(() => {
      useChatPrefs.getState().setAlign('both');
      useChatPrefs.getState().setCustomPhoto('data:image/webp;base64,VVNFUkFQaG90bw==');
    });

    expect(localStorage.getItem(chatPrefsStorageKey(USER_A.id))).toContain('VVNFUkFQaG90bw==');

    // Смена на B: фон A не утекает к B.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't2', user: USER_B });
    });
    expect(useChatPrefs.getState().align).toBe('one');
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();

    // Повторный вход A возвращает его фон, затем logout + resetSession сбрасывает стор и удаляет legacy-ключ.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't3', user: USER_A });
    });
    expect(useChatPrefs.getState().customPhotoUrl).toBe('data:image/webp;base64,VVNFUkFQaG90bw==');

    localStorage.setItem(
      'nodus-chat-prefs-v1',
      JSON.stringify({
        state: { align: 'both', wallpaperId: 'alpine-meadow', customPhotoUrl: null },
      }),
    );
    act(() => {
      useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
      resetSessionState(USER_A.id);
    });
    expect(localStorage.getItem('nodus-chat-prefs-v1')).toBeNull();
    expect(localStorage.getItem(chatPrefsStorageKey(null))).toBeNull();
    expect(useChatPrefs.getState().align).toBe('one');
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();
  });

  it('resetSessionState при активном USER_A не затирает его localStorage и не создаёт ключ :anonymous', () => {
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't1', user: USER_A });
    });
    act(() => {
      useChatPrefs.getState().setAlign('both');
      useChatPrefs.getState().setWallpaper('alpine-meadow');
    });
    const key = chatPrefsStorageKey(USER_A.id);
    const before = localStorage.getItem(key);
    expect(before).not.toBeNull();

    // Имитируем устаревший общий ключ :anonymous перед сбросом.
    localStorage.setItem(chatPrefsStorageKey(null), JSON.stringify({ state: { align: 'both' } }));

    act(() => {
      resetSessionState(USER_A.id);
    });

    expect(useChatPrefs.getState().align).toBe('one');
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
    expect(localStorage.getItem(key)).toBe(before);
    expect(localStorage.getItem('nodus-chat-prefs-v1:anonymous')).toBeNull();

    // В анонимном режиме запись в localStorage является строгим no-op.
    act(() => {
      useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
      useChatPrefs.getState().setAlign('both');
    });
    expect(localStorage.getItem('nodus-chat-prefs-v1:anonymous')).toBeNull();
  });
});
