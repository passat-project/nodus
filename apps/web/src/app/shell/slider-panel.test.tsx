// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { consumeEscape, markEscapePassthrough } from '../../shared/lib/overlay-layers.js';
import { SliderPanel } from './slider-panel.js';

// Видимость полосы читает роутер — вне RouterProvider подменяем (не предмет теста).
vi.mock('./rail-visibility.js', () => ({ useRailHidden: () => false }));
// Глобальные утилиты шапки зависят от QueryClient/Router — проверяются в global-utilities.test.tsx.
vi.mock('./global-utilities.js', () => ({
  GlobalUtilities: ({ surface }: { surface: string }) => (
    <div data-testid="global-utilities" data-surface={surface} />
  ),
}));

/** Поддельная WAAPI-анимация: события отпускаются тестом вручную. */
interface FakeAnimation {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
}

describe('SliderPanel: закрытие схлопыванием в источник', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function openWithSource() {
    const anims: FakeAnimation[] = [];
    // jsdom не реализует Element.animate.
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: () => {
        const anim: FakeAnimation = { onfinish: null, oncancel: null };
        anims.push(anim);
        return anim;
      },
    });
    const onClose = vi.fn();
    render(
      <SliderPanel
        title="Карточка"
        onClose={onClose}
        sourceRect={{ x: 0, y: 0, width: 10, height: 10 }}
      >
        <div />
      </SliderPanel>,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    return { anims, onClose };
  }

  it('отменённая анимация (oncancel) тоже закрывает панель — не зависает в closing', () => {
    const { anims, onClose } = openWithSource();
    expect(anims).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    act(() => anims[0]?.oncancel?.());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('закрытие однократно: finish, затем cancel доигравшей — onClose один раз', () => {
    const { anims, onClose } = openWithSource();
    act(() => anims[0]?.onfinish?.());
    act(() => anims[0]?.oncancel?.());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('после раскрытия промоушен снимается — слой перерисовывается в 1:1 (#969)', () => {
    render(
      <SliderPanel
        title="Карточка"
        onClose={vi.fn()}
        sourceRect={{ x: 0, y: 0, width: 10, height: 10 }}
      >
        <div />
      </SliderPanel>,
    );
    const section = screen.getByRole('dialog');
    expect(section.style.willChange).toBe('transform');

    // Чужие анимации (content-fade зон) промоушен не снимают: событие
    // приходит с дочернего элемента, а не с самой панели.
    const header = section.querySelector('header');
    fireEvent.animationEnd(header ?? section);
    expect(section.style.willChange).toBe('transform');

    fireEvent.animationEnd(section);
    expect(section.style.willChange).toBe('');
  });

  it('открытие без источника — постоянного промоушена нет (#969)', () => {
    render(
      <SliderPanel title="Карточка" onClose={vi.fn()}>
        <div />
      </SliderPanel>,
    );
    expect(screen.getByRole('dialog').style.willChange).toBe('');
  });

  it('закрытие промоутирует слой перед WAAPI и снимает его после (#969)', () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: () => ({ onfinish: null, oncancel: null }),
    });
    render(
      <SliderPanel
        title="Карточка"
        onClose={vi.fn()}
        sourceRect={{ x: 0, y: 0, width: 10, height: 10 }}
      >
        <div />
      </SliderPanel>,
    );
    const section = screen.getByRole('dialog');

    // Раскрытие осело — промоушена больше нет.
    fireEvent.animationEnd(section);
    expect(section.style.willChange).toBe('');

    // Клик «Закрыть»: на время WAAPI-схлопывания слой снова промоутирован.
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(section.style.willChange).toBe('transform');
  });

  it('закрытие в первые 430 мс не снимает промоушен: animationend раскрытия при closing игнорируется (#969)', () => {
    // openWithSource кликает «Закрыть» сразу после маунта — окно «закрытие
    // во время раскрытия», в котором animationend раскрытия ещё придёт.
    const { anims } = openWithSource();
    const section = screen.getByRole('dialog');
    expect(section.style.willChange).toBe('transform');

    fireEvent.animationEnd(section);
    // Промоушен нужен WAAPI-схлопыванию — событие раскрытия его не снимает.
    expect(section.style.willChange).toBe('transform');

    act(() => anims[0]?.onfinish?.());
    expect(section.style.willChange).toBe('');
  });

  it('корень помечается data-slider-open, пока жива хоть одна карточка (#948)', () => {
    // Признак читает globals.css (полосы таблиц за карточкой). Раньше это был
    // `html:has(section.slider-shadow)` — а `:has()` на корне ставил движок в
    // режим полной инвалидации стилей: ввод в мессенджере после раздела с
    // карточкой пересчитывал стили всего документа (gotchas frontend.md).
    const root = document.documentElement;
    expect(root.dataset.sliderOpen).toBeUndefined();

    const first = render(
      <SliderPanel title="Первая" onClose={vi.fn()}>
        <div />
      </SliderPanel>,
    );
    expect(root.dataset.sliderOpen).toBe('');

    // Стек карточек (ADR-0009): вторая поверх первой — флаг не снимается.
    const second = render(
      <SliderPanel title="Вторая" onClose={vi.fn()}>
        <div />
      </SliderPanel>,
    );
    first.unmount();
    expect(root.dataset.sliderOpen).toBe('');

    second.unmount();
    expect(root.dataset.sliderOpen).toBeUndefined();
    expect(root.dataset.sliderCount).toBeUndefined();
  });

  it('в режиме строгой проверки React счётчик симметричен маунту и размонтированию (#1017)', () => {
    // StrictMode дважды запускает эффект (маунт → очистка → маунт). Если
    // очистка и установка несимметричны, после первого размонтирования
    // признак #948 «залипнет» на корне навсегда.
    const root = document.documentElement;
    expect(root.dataset.sliderOpen).toBeUndefined();

    const panel = render(
      <StrictMode>
        <SliderPanel title="Строгая" onClose={vi.fn()}>
          <div />
        </SliderPanel>
      </StrictMode>,
    );
    expect(root.dataset.sliderOpen).toBe('');
    expect(root.dataset.sliderCount).toBe('1');

    panel.unmount();
    expect(root.dataset.sliderOpen).toBeUndefined();
    expect(root.dataset.sliderCount).toBeUndefined();
  });
});

/** Гейт Esc-слоёв (#1021): открытый поповер (реальное содержимое обёртки с
 *  data-state=open, не тултип) съедает Esc; обёртка в exit-анимации
 *  (data-state=closed) и тултип — не мешают панели закрыться. */
describe('SliderPanel: Esc и popper-слои (#1021)', () => {
  afterEach(() => {
    cleanup();
    document.querySelectorAll('[data-radix-popper-content-wrapper]').forEach((el) => el.remove());
  });

  function appendWrapper(content: string): void {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-radix-popper-content-wrapper', '');
    wrapper.innerHTML = content;
    document.body.append(wrapper);
  }

  it('Esc закрывает панель без источника (прямое onClose)', () => {
    const onClose = vi.fn();
    render(
      <SliderPanel title="Карточка" onClose={onClose}>
        <div />
      </SliderPanel>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('открытый поповер (data-state=open) съедает Esc — панель остаётся', () => {
    const onClose = vi.fn();
    render(
      <SliderPanel title="Карточка" onClose={onClose}>
        <div />
      </SliderPanel>,
    );
    appendWrapper('<div data-state="open" role="menu">меню</div>');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('обёртка в exit-анимации (data-state=closed) и открытый тултип Esc не глотают', () => {
    const onClose = vi.fn();
    render(
      <SliderPanel title="Карточка" onClose={onClose}>
        <div />
      </SliderPanel>,
    );
    appendWrapper('<div data-state="closed" role="menu">закрывается</div>');
    appendWrapper('<div data-state="open" role="tooltip">подсказка</div>');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc из редактора с markEscapePassthrough закрывает слайдер, но consumeEscape останавливает закрытие (#1311)', () => {
    const onClose = vi.fn();
    render(
      <SliderPanel title="Мессенджер" onClose={onClose}>
        <div />
      </SliderPanel>,
    );

    // Имитируем принудительный preventDefault из prosemirror-view captureKeyDown (keyCode 27)
    // после того, как RichChatField не обработал Escape и пометил событие на проброс.
    const passthrough = new KeyboardEvent('keydown', {
      key: 'Escape',
      keyCode: 27,
      bubbles: true,
      cancelable: true,
    });
    markEscapePassthrough(passthrough);
    passthrough.preventDefault();
    window.dispatchEvent(passthrough);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Если промежуточный слой (VaultWindow/AttachmentViewer) потребил Escape — слайдер не закрывается.
    onClose.mockClear();
    const consumed = new KeyboardEvent('keydown', {
      key: 'Escape',
      keyCode: 27,
      bubbles: true,
      cancelable: true,
    });
    markEscapePassthrough(consumed);
    consumed.preventDefault();
    consumeEscape(consumed);
    window.dispatchEvent(consumed);
    expect(onClose).not.toHaveBeenCalled();
  });
});
