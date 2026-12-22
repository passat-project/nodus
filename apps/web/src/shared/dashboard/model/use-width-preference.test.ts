// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAuthStore } from '../../auth-store.js';
import { resetSessionState } from '../../session-reset.js';
import { dashboardWidthStorageKey, useWidthPreference } from './use-width-preference.js';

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

describe('useWidthPreference: изоляция по пользователю и удаление legacy-ключа (W14-13)', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('сохраняет выбор в user-scoped ключ, сбрасывается при смене пользователя и чистит legacy-ключ', () => {
    localStorage.setItem('nodus-dashboard-width-override-v1', 'full');
    const ref = createRef<HTMLElement>();

    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't1', user: USER_A });
    });
    const { result } = renderHook(() => useWidthPreference(ref));

    // Legacy-ключ игнорируется.
    expect(result.current.widthOverride).toBeNull();

    act(() => {
      result.current.setWidthOverride('full');
    });
    expect(localStorage.getItem(dashboardWidthStorageKey(USER_A.id))).toBe('full');
    expect(result.current.widthOverride).toBe('full');

    // У пользователя B выбора нет — сбрасывается к null.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't2', user: USER_B });
    });
    expect(result.current.widthOverride).toBeNull();

    // Возврат к A восстанавливает его выбор; resetSessionState удаляет legacy-ключ.
    act(() => {
      useAuthStore.setState({ status: 'authenticated', accessToken: 't3', user: USER_A });
    });
    expect(result.current.widthOverride).toBe('full');

    act(() => {
      resetSessionState(USER_A.id);
    });
    expect(localStorage.getItem('nodus-dashboard-width-override-v1')).toBeNull();
  });
});
