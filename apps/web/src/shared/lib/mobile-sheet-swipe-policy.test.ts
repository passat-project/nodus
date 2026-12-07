// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  getSheetDismissDistancePx,
  hasSheetUserInput,
  resolveSheetSwipeAction,
} from './mobile-sheet-swipe-policy.js';

function createSheet(opts: { form?: boolean; height?: number } = {}) {
  const sheet = document.createElement('div');
  sheet.setAttribute(opts.form ? 'data-mobile-form' : 'data-mobile-sheet', opts.form ? '' : 'true');
  Object.defineProperty(sheet, 'offsetHeight', { configurable: true, value: opts.height ?? 500 });
  document.body.appendChild(sheet);
  return sheet;
}

describe('mobile-sheet-swipe-policy', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.style.removeProperty('--keyboard-inset');
  });

  it('рассчитывает безопасные пороги дистанции для пустой шторки и заполненной формы', () => {
    expect(getSheetDismissDistancePx(200, false)).toBe(110);
    expect(getSheetDismissDistancePx(500, false)).toBe(175);
    expect(getSheetDismissDistancePx(800, false)).toBe(200);

    expect(getSheetDismissDistancePx(300, true)).toBe(160);
    expect(getSheetDismissDistancePx(500, true)).toBe(225);
    expect(getSheetDismissDistancePx(800, true)).toBe(280);
  });

  it('защищает обычную шторку от короткого случайного сдвига, но закрывает уверенным фликом или протягиванием', () => {
    const sheet = createSheet({ height: 500 });

    // Короткое смахивание (45px) не закрывает шторку даже на высокой скорости.
    expect(resolveSheetSwipeAction({ sheet, dy: 45, velocity: 0.9 })).toBe('snap-back');

    // Если пользователь передумал и потянул палец обратно вверх, флик отменяется.
    expect(resolveSheetSwipeAction({ sheet, dy: 90, velocity: 0.9, lastStepDy: -4 })).toBe(
      'snap-back',
    );

    // Уверенный быстрый бросок вниз (≥ 72px, ≥ 0.65 px/ms) закрывает пустую шторку.
    expect(resolveSheetSwipeAction({ sheet, dy: 80, velocity: 0.8 })).toBe('close');

    // Медленное протягивание на ≥ 35% высоты (175px) закрывает шторку.
    expect(resolveSheetSwipeAction({ sheet, dy: 180, velocity: 0.2 })).toBe('close');
  });

  it('защищает заполненную форму от быстрого флика и требует осознанного длинного протягивания', () => {
    const form = createSheet({ form: true, height: 500 });
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Собрать смету по объекту';
    form.appendChild(input);

    expect(hasSheetUserInput(form)).toBe(true);
    // Быстрый флик и неполное протягивание (120px / 180px) откатываются.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 120, velocity: 1.4 })).toBe('snap-back');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 180, velocity: 0.9 })).toBe('snap-back');
    // Осознанное протягивание ≥ 45% (225px) закрывает форму.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 230, velocity: 0.3 })).toBe('close');
  });

  it('не считает поисковую строку внутри пикера заполненной формой', () => {
    const form = createSheet({ form: true, height: 500 });
    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Поиск сотрудника';
    search.value = 'Иван';
    form.appendChild(search);

    expect(hasSheetUserInput(form)).toBe(false);
    expect(resolveSheetSwipeAction({ sheet: form, dy: 85, velocity: 0.8 })).toBe('close');
  });

  it('при открытой клавиатуре первым свайпом вниз сворачивает только клавиатуру', () => {
    const form = createSheet({ form: true, height: 420 });
    const input = document.createElement('input');
    form.appendChild(input);
    input.focus();
    document.documentElement.style.setProperty('--keyboard-inset', '320px');

    // Маленькое дрожание пальца не трогает клавиатуру.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 20, velocity: 0.2 })).toBe('snap-back');
    // Протягивание вниз сворачивает клавиатуру, не закрывая саму форму.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 60, velocity: 0.3 })).toBe(
      'dismiss-keyboard',
    );
    expect(resolveSheetSwipeAction({ sheet: form, dy: 220, velocity: 1.0 })).toBe(
      'dismiss-keyboard',
    );

    // После сворачивания клавиатуры (--keyboard-inset: 0px) свайп работает на закрытие шторки.
    document.documentElement.style.setProperty('--keyboard-inset', '0px');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 180, velocity: 0.3 })).toBe('close');
  });
});
