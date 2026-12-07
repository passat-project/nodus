// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSheetKeyboardController,
  scrollFocusedFieldIntoView,
} from './mobile-field-autoscroll.js';

/** Создаёт нижнюю шторку с геометрией (jsdom не считает layout — задаём offset* вручную). */
function makeSheet(offsetTop: number, height: number) {
  const sheet = document.createElement('div');
  sheet.setAttribute('data-mobile-form', '');
  Object.defineProperty(sheet, 'offsetTop', { configurable: true, value: offsetTop });
  Object.defineProperty(sheet, 'offsetHeight', { configurable: true, value: height });
  const body = document.createElement('div');
  body.setAttribute('data-mobile-form-body', '');
  body.style.paddingBottom = '12px';
  const input = document.createElement('input');
  body.appendChild(input);
  sheet.appendChild(body);
  document.body.appendChild(sheet);
  return { sheet, body, input };
}

describe('mobile-field-autoscroll', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('плавно прокручивает форму к нижнему полю, перекрытому клавиатурой, и не трогает уже видимое поле', () => {
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: { offsetTop: 0, height: 480 },
    });

    const form = document.createElement('div');
    form.setAttribute('data-mobile-form', '');
    const body = document.createElement('div');
    body.setAttribute('data-mobile-form-body', '');
    body.style.overflowY = 'auto';
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 360 });
    body.scrollTop = 0;
    const scrollTo = vi.fn(({ top }: { top: number }) => {
      body.scrollTop = top;
    });
    body.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    body.getBoundingClientRect = () =>
      ({ top: 80, bottom: 440, height: 360, left: 0, right: 390, width: 390 }) as DOMRect;

    const label = document.createElement('label');
    const input = document.createElement('input');
    label.appendChild(input);
    body.appendChild(label);
    form.appendChild(body);
    document.body.appendChild(form);

    // Поле внизу (top=460, bottom=520) — ниже видимой зоны (440 - 24 = 416): должно докрутить.
    label.getBoundingClientRect = () =>
      ({ top: 460, bottom: 520, height: 60, left: 16, right: 374, width: 358 }) as DOMRect;

    expect(scrollFocusedFieldIntoView(input)).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 104, behavior: 'smooth' });

    // Поле уже в видимой зоне (top=150, bottom=210) — скролл не дёргается.
    scrollTo.mockClear();
    label.getBoundingClientRect = () =>
      ({ top: 150, bottom: 210, height: 60, left: 16, right: 374, width: 358 }) as DOMRect;
    expect(scrollFocusedFieldIntoView(input)).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('не вмешивается в композер чата (data-mobile-keyboard-safe)', () => {
    const composer = document.createElement('form');
    composer.setAttribute('data-mobile-keyboard-safe', '');
    const input = document.createElement('textarea');
    composer.appendChild(input);
    document.body.appendChild(composer);

    expect(scrollFocusedFieldIntoView(input)).toBe(false);
  });

  it('короткую шторку фиксирует по верху, поднимает сразу по тапу и подстраивает только к устоявшейся клавиатуре', () => {
    vi.useFakeTimers();
    let layout = 800;
    const controller = createSheetKeyboardController({ layoutHeight: () => layout, pan: () => 0 });
    const { sheet, input } = makeSheet(560, 240);

    // Тап: клавиатуры ещё нет — шторка прибита по верхней кромке и сразу едет вверх по оценке (448).
    controller.focusIn(input, false, null);
    expect(sheet.style.getPropertyValue('top')).toBe('560px');
    expect(sheet.style.getPropertyValue('bottom')).toBe('auto');
    expect(sheet.style.getPropertyValue('height')).toBe('240px');
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -352px');

    // Нижняя панель браузера спряталась (страница выросла) — шторка не двигается.
    layout = 856;
    controller.sync(null);
    expect(sheet.style.getPropertyValue('top')).toBe('560px');

    // Перелёт замера (430) сменяется устоявшимся значением (480): применяется только последнее.
    controller.sync(430);
    controller.sync(480);
    vi.advanceTimersByTime(100);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -320px');

    // Клавиатура скрылась: шторка опускается, а отпускается после возврата панели браузера.
    controller.sync(null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 0');
    expect(sheet.style.getPropertyValue('top')).toBe('560px');
    layout = 800;
    controller.sync(null);
    expect(sheet.style.getPropertyValue('top')).toBe('');
    expect(controller.isLocked()).toBe(false);

    // Следующий тап поднимает шторку сразу на запомненную высоту клавиатуры — без второго скачка.
    controller.focusIn(input, false, null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -320px');
    controller.release();
  });

  it('высокую форму не двигает: только запас снизу у тела под клавиатуру', () => {
    const controller = createSheetKeyboardController({ layoutHeight: () => 800, pan: () => 0 });
    const { sheet, body, input } = makeSheet(100, 700);

    controller.focusIn(input, true, 480);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 0');
    expect(sheet.style.getPropertyValue('top')).toBe('100px');
    // Перекрытие 800 - 480 = 320 + запас 24 + исходные 12 = 356px.
    expect(body.style.paddingBottom).toBe('356px');

    controller.release();
    expect(sheet.style.getPropertyValue('height')).toBe('');
    expect(body.style.paddingBottom).toBe('12px');
  });
});
