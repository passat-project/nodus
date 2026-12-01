// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { PressRoundView } from '@nodus/contracts';

import { pressFirst, pressWithdrawItem, withdrawItemOf } from './task-press-withdraw.js';

describe('pressWithdrawItem (#965)', () => {
  it('отдельный пункт панели с подписью настройки и действием отзыва', () => {
    const onWithdraw = vi.fn();
    const press = {
      transitionId: 'tr1',
      labels: { withdraw: 'Отозвать мою отметку' },
    } as unknown as PressRoundView;
    const item = pressWithdrawItem(press, false, onWithdraw);
    expect(item.id).toBe('tr1:withdraw');
    expect(item.name).toBe('Отозвать мою отметку');
    expect(item.running).toBe(false);
    item.onSelect();
    expect(onWithdraw).toHaveBeenCalledOnce();
  });

  it('коллективная кнопка ставится первой в слоте', () => {
    const items = [{ id: 'a' }, { id: 'tr1' }, { id: 'b' }];
    expect(pressFirst(items, 'tr1').map((item) => item.id)).toEqual(['tr1', 'a', 'b']);
  });

  it('без права отзыва пункт не создаётся', () => {
    expect(withdrawItemOf({ canWithdraw: false } as never, false, vi.fn())).toBeNull();
  });
});
