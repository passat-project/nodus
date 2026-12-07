// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scrollFocusedFieldIntoView } from './mobile-field-autoscroll.js';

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
});
