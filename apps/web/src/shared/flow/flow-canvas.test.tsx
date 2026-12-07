// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import { FlowCanvas } from './flow-canvas.js';

/** Минимальный полифил ResizeObserver/DOMMatrixReadOnly для ReactFlow в jsdom. */
beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    // @ts-expect-error упрощённый полифил для расчёта трансформаций ReactFlow в jsdom
    globalThis.DOMMatrixReadOnly = class {
      m22 = 1;
      constructor() {}
    };
  }
});

afterEach(() => {
  cleanup();
});

describe('FlowCanvas — изоляция глобальных клавиш (#1307)', () => {
  it('не перехватывает Space и Shift+Space в contenteditable-редакторе поверх холста', () => {
    const { getByTestId } = render(
      <div>
        <ReactFlowProvider>
          <FlowCanvas nodes={[]} edges={[]} interactive />
        </ReactFlowProvider>
        <div data-testid="editor" contentEditable suppressContentEditableWarning>
          <p data-testid="inner">Привет,</p>
        </div>
      </div>,
    );

    const editor = getByTestId('editor');
    const inner = getByTestId('inner');

    // Shift+Space (частый случай в русской раскладке после запятой/заглавной буквы).
    const shiftSpace = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(shiftSpace);
    expect(shiftSpace.defaultPrevented).toBe(false);

    // Одиночный Space на дочернем узле без собственного атрибута contenteditable.
    const plainSpace = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(plainSpace);
    expect(plainSpace.defaultPrevented).toBe(false);
  });

  it('гасит глобальные клавиши (Backspace/Delete/Control/Space), когда холст накрыт слайдером', () => {
    render(
      <SurfaceVisibilityProvider visible={false}>
        <ReactFlowProvider>
          <FlowCanvas nodes={[]} edges={[]} interactive />
        </ReactFlowProvider>
      </SurfaceVisibilityProvider>,
    );

    for (const init of [
      { key: ' ', code: 'Space' },
      { key: ' ', code: 'Space', shiftKey: true },
      { key: 'Shift', code: 'ShiftLeft', shiftKey: true },
      { key: 'Control', code: 'ControlLeft', ctrlKey: true },
      { key: 'Backspace', code: 'Backspace' },
      { key: 'Delete', code: 'Delete' },
    ]) {
      const event = new KeyboardEvent('keydown', {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented, `клавиша ${init.code}`).toBe(false);
    }
  });
});
