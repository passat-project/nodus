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

  it('рассчитывает пороги дистанции без зависимости от скорости для пустой шторки и заполненной формы', () => {
    expect(getSheetDismissDistancePx(200, false)).toBe(150);
    expect(getSheetDismissDistancePx(500, false)).toBe(200);
    expect(getSheetDismissDistancePx(800, false)).toBe(260);

    expect(getSheetDismissDistancePx(300, true)).toBe(200);
    expect(getSheetDismissDistancePx(500, true)).toBe(250);
    expect(getSheetDismissDistancePx(800, true)).toBe(320);
  });

  it('не закрывает обычную шторку коротким свайпом (даже быстрым), а только после протягивания ≥ 40%', () => {
    const sheet = createSheet({ height: 500 });

    // Короткие жесты (45px, 120px, 199px) всегда откатываются независимо от скорости.
    expect(resolveSheetSwipeAction({ sheet, dy: 45 })).toBe('snap-back');
    expect(resolveSheetSwipeAction({ sheet, dy: 120 })).toBe('snap-back');
    expect(resolveSheetSwipeAction({ sheet, dy: 199 })).toBe('snap-back');

    // Протягивание ≥ 40% высоты (200px) закрывает шторку.
    expect(resolveSheetSwipeAction({ sheet, dy: 200 })).toBe('close');
  });

  it('требует протянуть заполненную форму не меньше половины высоты (≥ 50%)', () => {
    const form = createSheet({ form: true, height: 500 });
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Собрать смету по объекту';
    form.appendChild(input);

    expect(hasSheetUserInput(form)).toBe(true);
    // Даже 200px (порог пустой шторки) для заполненной формы недостаточно — откат.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 200 })).toBe('snap-back');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 249 })).toBe('snap-back');
    // Осознанное протягивание ≥ 50% (250px) закрывает форму.
    expect(resolveSheetSwipeAction({ sheet: form, dy: 250 })).toBe('close');
  });

  it('не считает поисковую строку внутри пикера заполненной формой', () => {
    const form = createSheet({ form: true, height: 500 });
    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Поиск сотрудника';
    search.value = 'Иван';
    form.appendChild(search);

    expect(hasSheetUserInput(form)).toBe(false);
    expect(resolveSheetSwipeAction({ sheet: form, dy: 200 })).toBe('close');
  });

  it('при открытой клавиатуре первым свайпом вниз (≥ 64px) сворачивает только клавиатуру', () => {
    const form = createSheet({ form: true, height: 420 });
    const input = document.createElement('input');
    form.appendChild(input);
    input.focus();
    document.documentElement.style.setProperty('--keyboard-inset', '320px');

    expect(resolveSheetSwipeAction({ sheet: form, dy: 40 })).toBe('snap-back');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 64 })).toBe('dismiss-keyboard');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 260 })).toBe('dismiss-keyboard');

    // После сворачивания клавиатуры (--keyboard-inset: 0px) свайп работает на закрытие шторки.
    document.documentElement.style.setProperty('--keyboard-inset', '0px');
    expect(resolveSheetSwipeAction({ sheet: form, dy: 170 })).toBe('close');
  });
});
