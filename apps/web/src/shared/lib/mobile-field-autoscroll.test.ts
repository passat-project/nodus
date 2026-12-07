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

  it('прокручивает тело формы, а не внутренний скролл редактора описания', () => {
    const { body } = makeSheet(0, 600);
    const editorScroll = document.createElement('div');
    editorScroll.style.overflowY = 'auto';
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    editorScroll.appendChild(editable);
    body.appendChild(editorScroll);
    body.style.overflowY = 'auto';
    const scrollTo = vi.fn();
    body.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    body.getBoundingClientRect = () =>
      ({ top: 60, bottom: 560, height: 500, left: 0, right: 390, width: 390 }) as DOMRect;
    editable.getBoundingClientRect = () =>
      ({ top: 420, bottom: 520, height: 100, left: 16, right: 374, width: 358 }) as DOMRect;

    expect(scrollFocusedFieldIntoView(editable, { visibleBottom: 400 })).toBe(true);
    expect(scrollTo).toHaveBeenCalled();
  });

  it('короткую шторку клавиатура толкает вверх: сразу по тапу, затем один раз к устоявшейся высоте', () => {
    vi.useFakeTimers();
    let layout = 800;
    const controller = createSheetKeyboardController({ layoutHeight: () => layout, pan: () => 0 });
    const { sheet, input } = makeSheet(560, 240);

    // Тап: клавиатуры ещё нет — шторка прибита по верху и сразу едет над ожидаемой кромкой (448).
    controller.focusIn(input, false, null);
    expect(sheet.style.getPropertyValue('top')).toBe('560px');
    expect(sheet.style.getPropertyValue('bottom')).toBe('auto');
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -352px');
    expect(sheet.style.getPropertyValue('height')).toBe('240px');

    // Нижняя панель браузера спряталась (страница выросла) — шторку это не двигает.
    layout = 856;
    controller.sync(null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -352px');

    // Перелёт замера (430) сменяется устоявшимся значением (480): применяется только последнее.
    controller.sync(430);
    controller.sync(480);
    vi.advanceTimersByTime(100);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -320px');

    // Клавиатура скрылась: шторка плавно опускается и отпускается после возврата панели браузера.
    controller.sync(null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 0px');
    layout = 800;
    vi.advanceTimersByTime(300);
    expect(controller.isLocked()).toBe(false);
    expect(sheet.style.getPropertyValue('top')).toBe('');

    // Следующий тап поднимает шторку сразу на запомненную высоту — одним движением.
    controller.focusIn(input, false, null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -320px');
    controller.release();
  });

  it('высокую форму ужимает через GPU-подъём футера без clip-path и не теряет фиксацию высоты при sync()', () => {
    vi.useFakeTimers();
    const controller = createSheetKeyboardController({ layoutHeight: () => 800, pan: () => 0 });
    const { sheet, input } = makeSheet(20, 780);
    const footer = document.createElement('div');
    footer.setAttribute('data-slot', 'dialog-footer');
    sheet.appendChild(footer);

    // Тап до выезда клавиатуры (фаза predicted, предсказание 0.56 * 800 = 448 → высота 436).
    controller.focusIn(input, false, null);
    expect(sheet.style.getPropertyValue('translate')).toBe('0 -8px');
    expect(sheet.style.getPropertyValue('clip-path')).toBe('');
    expect(footer.style.getPropertyValue('transform')).toBe('translate3d(0, -344px, 0)');

    // Клавиатура начинает выезжать (sync переводит фазу в open) — commitTimer не должен убиться.
    vi.advanceTimersByTime(50);
    controller.sync(450);

    // После окончания движения высота фиксируется в 436px, а transform футера очищается.
    vi.advanceTimersByTime(220);
    expect(sheet.style.getPropertyValue('height')).toBe('436px');
    expect(footer.style.getPropertyValue('transform')).toBe('');

    controller.release();
    expect(sheet.style.getPropertyValue('height')).toBe('');
    expect(sheet.style.getPropertyValue('translate')).toBe('');
    expect(footer.style.getPropertyValue('transform')).toBe('');
  });
});
