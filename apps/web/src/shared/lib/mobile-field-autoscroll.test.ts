// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createSheetKeyboardController,
  scrollFocusedFieldIntoView,
} from './mobile-field-autoscroll.js';

describe('mobile-field-autoscroll', () => {
  afterEach(() => {
    document.body.innerHTML = '';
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

  it('замораживает высоту высокой шторки формы и добавляет скролл-запас снизу без движения рамки', () => {
    const sheet = document.createElement('div');
    sheet.setAttribute('data-mobile-form', '');
    sheet.getBoundingClientRect = () =>
      ({ top: 120, bottom: 800, height: 680, left: 0, right: 390, width: 390 }) as DOMRect;

    const body = document.createElement('div');
    body.setAttribute('data-mobile-form-body', '');
    body.style.paddingBottom = '12px';
    body.getBoundingClientRect = () =>
      ({ top: 180, bottom: 726, height: 546, left: 0, right: 390, width: 390 }) as DOMRect;

    const input = document.createElement('input');
    body.appendChild(input);
    sheet.appendChild(body);
    document.body.appendChild(sheet);

    const controller = createSheetKeyboardController();
    controller.sync({
      insetPx: 320,
      layoutHeight: 800,
      visualBottom: 480,
      activeElement: input,
    });

    // Внешняя шторка заморожена по исходной высоте и не сдвигается.
    expect(sheet.style.height).toBe('680px');
    expect(sheet.style.translate).toBe('');
    // Скролл-тело получило запас на реальное перекрытие (726 - 480 = 246) + 24 + исходные 12 = 282px.
    expect(body.style.paddingBottom).toBe('282px');

    // После закрытия клавиатуры стили чисто восстанавливаются.
    controller.sync({
      insetPx: 0,
      layoutHeight: 800,
      visualBottom: 800,
      activeElement: input,
    });
    expect(sheet.style.height).toBe('');
    expect(body.style.paddingBottom).toBe('12px');
  });

  it('поднимает короткий диалог (1 поле) через GPU translate ровно над клавиатурой', () => {
    const sheet = document.createElement('div');
    sheet.setAttribute('data-mobile-form', '');
    sheet.getBoundingClientRect = () =>
      ({ top: 560, bottom: 800, height: 240, left: 0, right: 390, width: 390 }) as DOMRect;
    const input = document.createElement('input');
    sheet.appendChild(input);
    document.body.appendChild(sheet);

    const controller = createSheetKeyboardController();
    controller.sync({
      insetPx: 320,
      layoutHeight: 800,
      visualBottom: 480,
      activeElement: input,
    });

    expect(sheet.style.translate).toBe('0 -320px');
    expect(sheet.style.height).toBe('');

    controller.release();
    expect(sheet.style.translate).toBe('');
  });
});
