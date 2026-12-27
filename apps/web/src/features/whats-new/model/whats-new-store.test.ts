import { describe, expect, it } from 'vitest';

import { resetSessionState } from '../../../shared/session-reset.js';
import { useWhatsNewStore } from './whats-new-store.js';

describe('useWhatsNewStore — сброс при смене сессии (#1915)', () => {
  it('закрывает открытую панель «Что нового» при resetSessionState(), сохраняя seen', () => {
    useWhatsNewStore.getState().show('user-1', '1.0.40', 'manual');
    expect(useWhatsNewStore.getState().open).toBe(true);

    resetSessionState('user-1');

    expect(useWhatsNewStore.getState().open).toBe(false);
    expect(useWhatsNewStore.getState().seen['user-1']).toBe('1.0.40');
  });
});
