// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { usePresenceStatus, usePresenceStore } from './presence-store.js';

describe('presence-store (#104, #772)', () => {
  beforeEach(() => {
    usePresenceStore.getState().reset();
  });

  it('applySnapshot сохраняет online и away и отбрасывает старые/offline записи', () => {
    usePresenceStore.getState().setStatus('u-old', 'online');
    usePresenceStore.getState().applySnapshot([
      { user: { id: 'u-1' }, status: 'online' },
      { user: { id: 'u-2' }, status: 'away' },
      { user: { id: 'u-3' }, status: 'offline' },
    ]);
    expect(usePresenceStore.getState().statuses).toEqual({
      'u-1': 'online',
      'u-2': 'away',
    });
  });

  it('setStatus переключает online/away/offline и не мутирует стор на дублях', () => {
    const store = usePresenceStore.getState();
    store.setStatus('u-1', 'online');
    const afterOnline = usePresenceStore.getState().statuses;
    expect(afterOnline['u-1']).toBe('online');

    // Повторный тот же статус не создаёт новый объект карты.
    usePresenceStore.getState().setStatus('u-1', 'online');
    expect(usePresenceStore.getState().statuses).toBe(afterOnline);

    usePresenceStore.getState().setStatus('u-1', 'away');
    expect(usePresenceStore.getState().statuses['u-1']).toBe('away');

    usePresenceStore.getState().setStatus('u-1', 'offline');
    expect(usePresenceStore.getState().statuses['u-1']).toBeUndefined();

    // Повторный offline для отсутствующего ключа тоже no-op.
    const afterOffline = usePresenceStore.getState().statuses;
    usePresenceStore.getState().setStatus('u-1', 'offline');
    expect(usePresenceStore.getState().statuses).toBe(afterOffline);
  });

  it('usePresenceStatus возвращает реальный статус или offline для пустого id', () => {
    usePresenceStore.getState().setStatus('u-1', 'away');
    expect(renderHook(() => usePresenceStatus('u-1')).result.current).toBe('away');
    expect(renderHook(() => usePresenceStatus('u-missing')).result.current).toBe('offline');
    expect(renderHook(() => usePresenceStatus(null)).result.current).toBe('offline');
  });
});
