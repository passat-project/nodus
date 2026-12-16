// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ResizableLeftPane,
  clampLeftPaneWidth,
  computeEffectiveMaxWidth,
  readStoredLeftPaneWidth,
  writeStoredLeftPaneWidth,
} from './resizable-left-pane.js';

const TEST_KEY = 'nodus-test-left-pane-w';

function pointer(type: string, clientX: number) {
  return new PointerEvent(type, { clientX, bubbles: true, cancelable: true });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ResizableLeftPane: чистые утилиты ширины', () => {
  it('clampLeftPaneWidth зажимает и округляет значение в диапазоне [min, max]', () => {
    expect(clampLeftPaneWidth(120, 200, 460)).toBe(200);
    expect(clampLeftPaneWidth(999, 200, 460)).toBe(460);
    expect(clampLeftPaneWidth(333.6, 200, 460)).toBe(334);
    expect(clampLeftPaneWidth(150, 300, 200)).toBe(300);
  });

  it('computeEffectiveMaxWidth учитывает maxWidth, maxRatio и minOtherWidth', () => {
    // Неизмеренный родитель (0) — возвращается статический maxWidth.
    expect(
      computeEffectiveMaxWidth({
        parentWidth: 0,
        minWidth: 340,
        maxWidth: 560,
        minOtherWidth: 360,
        maxRatio: 0.45,
      }),
    ).toBe(560);

    // Широкий экран (1600): maxWidth 560 меньше 0.45*1600=720 и 1600-360=1240.
    expect(
      computeEffectiveMaxWidth({
        parentWidth: 1600,
        minWidth: 340,
        maxWidth: 560,
        minOtherWidth: 360,
        maxRatio: 0.45,
      }),
    ).toBe(560);

    // Узкий экран (900): 0.45*900 = 405 < 560 и < 900-360 = 540.
    expect(
      computeEffectiveMaxWidth({
        parentWidth: 900,
        minWidth: 340,
        maxWidth: 560,
        minOtherWidth: 360,
        maxRatio: 0.45,
      }),
    ).toBe(405);

    // Очень узкий экран (600): 600 - 360 = 240, зажимается снизу minWidth = 340.
    expect(
      computeEffectiveMaxWidth({
        parentWidth: 600,
        minWidth: 340,
        maxWidth: 560,
        minOtherWidth: 360,
        maxRatio: 0.45,
      }),
    ).toBe(340);
  });

  it('readStoredLeftPaneWidth и writeStoredLeftPaneWidth безопасно работают с localStorage', () => {
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(440);

    writeStoredLeftPaneWidth(TEST_KEY, 495.4);
    expect(window.localStorage.getItem(TEST_KEY)).toBe('495');
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(495);

    // Некорректные данные откатываются к дефолту, запредельные — зажимаются.
    window.localStorage.setItem(TEST_KEY, 'not-a-number');
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(440);
    window.localStorage.setItem(TEST_KEY, '9999');
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(560);

    // null удаляет сохранённый ключ.
    writeStoredLeftPaneWidth(TEST_KEY, null);
    expect(window.localStorage.getItem(TEST_KEY)).toBeNull();
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(440);
  });

  it('readStoredLeftPaneWidth и writeStoredLeftPaneWidth не падают при ошибке localStorage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(readStoredLeftPaneWidth(TEST_KEY, 440, 340, 560)).toBe(440);
    expect(() => writeStoredLeftPaneWidth(TEST_KEY, 480)).not.toThrow();
  });
});

describe('ResizableLeftPane: компонент и взаимодействия', () => {
  it('рендерит дефолтную ширину, сохраняет drag в localStorage и сбрасывает по двойному клику', () => {
    const paneRef = createRef<HTMLElement | null>();
    render(
      <div style={{ width: '1600px' }}>
        <ResizableLeftPane
          as="aside"
          paneRef={paneRef}
          storageKey={TEST_KEY}
          defaultWidth={440}
          minWidth={340}
          maxWidth={560}
        >
          <span>Контент</span>
        </ResizableLeftPane>
      </div>,
    );

    const aside = paneRef.current!;
    expect(aside.tagName).toBe('ASIDE');
    expect(aside.style.width).toBe('440px');

    aside.getBoundingClientRect = () => ({ width: 440 }) as DOMRect;
    const splitter = screen.getByRole('separator');
    fireEvent.pointerDown(splitter, { button: 0, clientX: 440 });
    window.dispatchEvent(pointer('pointermove', 500));
    window.dispatchEvent(pointer('pointerup', 500));

    expect(aside.style.width).toBe('500px');
    expect(window.localStorage.getItem(TEST_KEY)).toBe('500');

    // Двойной клик возвращает стартовую ширину и очищает ключ.
    fireEvent.doubleClick(splitter);
    expect(aside.style.width).toBe('440px');
    expect(window.localStorage.getItem(TEST_KEY)).toBeNull();
  });

  it('синхронизирует ширину между двумя экземплярами с общим ключом и через StorageEvent', () => {
    const refA = createRef<HTMLElement | null>();
    const refB = createRef<HTMLElement | null>();
    render(
      <div>
        <ResizableLeftPane
          as="div"
          paneRef={refA}
          storageKey={TEST_KEY}
          defaultWidth={440}
          minWidth={340}
          maxWidth={560}
        >
          A
        </ResizableLeftPane>
        <ResizableLeftPane
          as="div"
          paneRef={refB}
          storageKey={TEST_KEY}
          defaultWidth={440}
          minWidth={340}
          maxWidth={560}
        >
          B
        </ResizableLeftPane>
      </div>,
    );

    const splitters = screen.getAllByRole('separator');
    fireEvent.keyDown(splitters[0]!, { key: 'ArrowRight', shiftKey: true });

    expect(refA.current?.style.width).toBe('464px');
    expect(refB.current?.style.width).toBe('464px');

    // Внешнее обновление из другой вкладки браузера.
    act(() => {
      window.localStorage.setItem(TEST_KEY, '390');
      window.dispatchEvent(new StorageEvent('storage', { key: TEST_KEY, newValue: '390' }));
    });
    expect(refA.current?.style.width).toBe('390px');
    expect(refB.current?.style.width).toBe('390px');
  });

  it('мягко поджимает панель на узком родителе, не перезатирая сохранённую ширину в localStorage', () => {
    window.localStorage.setItem(TEST_KEY, '540');

    let resizeCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const paneRef = createRef<HTMLElement | null>();
    const { container } = render(
      <div data-testid="parent">
        <ResizableLeftPane
          paneRef={paneRef}
          storageKey={TEST_KEY}
          defaultWidth={440}
          minWidth={340}
          maxWidth={560}
          minOtherWidth={360}
          maxRatio={0.45}
        >
          Список
        </ResizableLeftPane>
      </div>,
    );

    const parent = container.firstElementChild as HTMLDivElement;
    // Сначала узкий экран 900px → effectiveMax = 405px.
    Object.defineProperty(parent, 'clientWidth', { value: 900, configurable: true });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    expect(paneRef.current?.style.width).toBe('405px');
    expect(window.localStorage.getItem(TEST_KEY)).toBe('540');

    // Развернули окно до 1600px → вернулись сохранённые 540px.
    Object.defineProperty(parent, 'clientWidth', { value: 1600, configurable: true });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    expect(paneRef.current?.style.width).toBe('540px');
  });
});
