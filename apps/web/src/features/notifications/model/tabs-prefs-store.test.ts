// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../../../shared/auth-store.js';
import { resetSessionState } from '../../../shared/session-reset.js';
import { notificationTabsStorageKey, useNotificationTabsStore } from './tabs-prefs-store.js';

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

describe('tabs-prefs-store: изоляция по пользователю и сброс сессии (W14-13)', () => {
  beforeEach(() => {
    localStorage.clear();
    useNotificationTabsStore.setState({ custom: [], hiddenSystem: [], order: [] });
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('пишет вкладки в user-scoped ключ и не пишет в localStorage при userId === null', () => {
    act(() => {
      useNotificationTabsStore.getState().hideSystemTab('mentions');
    });
    expect(localStorage.length).toBe(0);

    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't', user: USER_A });
    });
    act(() => {
      useNotificationTabsStore.getState().addTab('Посты', ['chat.channel_post'], []);
      useNotificationTabsStore.getState().hideSystemTab('urgent');
      useNotificationTabsStore.getState().setOrder(['mentions', 'tasks']);
    });

    const raw = localStorage.getItem(notificationTabsStorageKey(USER_A.id));
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!).state.hiddenSystem).toEqual(['urgent']);
    expect(JSON.parse(raw!).state.custom).toHaveLength(1);
    expect(JSON.parse(raw!).state.order).toEqual(['mentions', 'tasks']);
  });

  it('смена пользователя перечитывает свои вкладки, а resetSession сбрасывает память и удаляет legacy-ключ', () => {
    localStorage.setItem(
      'nodus-notification-tabs-v1',
      JSON.stringify({ state: { custom: [], hiddenSystem: ['high'] }, version: 1 }),
    );

    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't1', user: USER_A });
    });
    act(() => {
      useNotificationTabsStore.getState().hideSystemTab('mentions');
      useNotificationTabsStore.getState().setOrder(['urgent', 'tasks']);
    });

    // Пользователь B не видит скрытых вкладок и порядка пользователя A.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't2', user: USER_B });
    });
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
    expect(useNotificationTabsStore.getState().custom).toEqual([]);
    expect(useNotificationTabsStore.getState().order).toEqual([]);

    // Повторный вход A возвращает его сохранённые вкладки и порядок.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't3', user: USER_A });
    });
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual(['mentions']);
    expect(useNotificationTabsStore.getState().order).toEqual(['urgent', 'tasks']);

    act(() => {
      resetSessionState(USER_A.id);
    });
    expect(localStorage.getItem('nodus-notification-tabs-v1')).toBeNull();
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
    expect(useNotificationTabsStore.getState().custom).toEqual([]);
    expect(useNotificationTabsStore.getState().order).toEqual([]);
  });

  it('resetSessionState при всё ещё активном USER_A не затирает его localStorage', () => {
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't1', user: USER_A });
    });
    act(() => {
      useNotificationTabsStore.getState().addTab('Важные', ['chat.channel_post'], []);
      useNotificationTabsStore.getState().hideSystemTab('mentions');
    });
    const key = notificationTabsStorageKey(USER_A.id);
    const before = localStorage.getItem(key);
    expect(before).not.toBeNull();

    act(() => {
      resetSessionState(USER_A.id);
    });

    expect(useNotificationTabsStore.getState().custom).toEqual([]);
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
    expect(localStorage.getItem(key)).toBe(before);
    expect(localStorage.getItem('nodus-notification-tabs-v1:anonymous')).toBeNull();
  });
});
