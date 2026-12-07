// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isEscapePassthrough } from '../lib/overlay-layers.js';
import { RichTextBubbleMenu } from './rich-text-bubble-menu.js';
import { RichTextEditor } from './rich-text-editor.js';
import { createRichTextExtensions } from './rich-text-extensions.js';
import { measureSelectionBox, resolveSelectionTextBounds } from './rich-text-selection-rect.js';

afterEach(() => {
  cleanup();
});

describe('rich-text-selection-rect и Ctrl+A (#1310)', () => {
  it('Ctrl+A (EN и RU Ctrl+Ф) на одиночном параграфе выделяет ровно текст, а не блок целиком', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: 'при',
      contentType: 'markdown',
    });
    try {
      const dom = editor.view.dom;
      // Сначала проверяем EN Ctrl+A.
      const en = new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyA',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      dom.dispatchEvent(en);
      expect(en.defaultPrevented).toBe(true);
      expect(editor.state.selection.from).toBe(1);
      expect(editor.state.selection.to).toBe(4);

      // Сбрасываем выделение и проверяем RU Ctrl+Ф.
      editor.commands.setTextSelection(1);
      const ru = new KeyboardEvent('keydown', {
        key: 'ф',
        code: 'KeyA',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      dom.dispatchEvent(ru);
      expect(ru.defaultPrevented).toBe(true);
      expect(editor.state.selection.from).toBe(1);
      expect(editor.state.selection.to).toBe(4);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('resolveSelectionTextBounds и RichTextBubbleMenu позиционируют пилюлю над 3 буквами даже при AllSelection', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: 'при',
      contentType: 'markdown',
    });
    try {
      // Имитируем AllSelection (0..5) снаружи <p>.
      editor.commands.selectAll();
      expect(editor.state.selection.from).toBe(0);
      expect(editor.state.selection.to).toBe(5);
      expect(resolveSelectionTextBounds(editor.state.doc, 0, 5)).toEqual({ from: 1, to: 4 });

      // Позиции блока (0 и 5) дают ширину всего композера (100..900),
      // а текстовые позиции (1 и 4) — ровно 3 буквы (100..130).
      vi.spyOn(editor, 'isFocused', 'get').mockReturnValue(true);
      vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) => {
        if (pos === 1) return { left: 100, right: 100, top: 300, bottom: 320 };
        if (pos === 4) return { left: 130, right: 130, top: 300, bottom: 320 };
        return { left: 100, right: 900, top: 300, bottom: 320 };
      });

      const box = measureSelectionBox(editor);
      expect(box).toEqual({ left: 100, right: 130, top: 300, bottom: 320 });

      // Ширина пилюли chat = 250px; центр 3 букв = 115px → left = max(12, 115 - 125) = 12px
      // (а по центру композера было бы 500 - 125 = 375px!).
      render(<RichTextBubbleMenu editor={editor} />);
      const menu = screen.getByTestId('rt-bubble-menu');
      expect(Number.parseFloat(menu.style.left)).toBeLessThan(50);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('measureSelectionBox на многострочном выделении объединяет Range.getClientRects() и падает на coordsAtPos при пустых rect (#1310)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: 'Первая длинная строка\n\nВторая',
      contentType: 'markdown',
    });
    const origGetClientRects = Range.prototype.getClientRects;
    try {
      editor.commands.selectAll();
      // Имитируем две строки с разным top (> 4px).
      vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) =>
        pos <= 22
          ? { left: 100, right: 100, top: 200, bottom: 220 }
          : { left: 140, right: 140, top: 240, bottom: 260 },
      );

      Range.prototype.getClientRects = () =>
        [
          new DOMRect(100, 200, 260, 20),
          new DOMRect(100, 240, 60, 20),
          new DOMRect(0, 0, 0, 0),
        ] as unknown as DOMRectList;

      expect(measureSelectionBox(editor)).toEqual({
        left: 100,
        right: 360,
        top: 200,
        bottom: 260,
      });

      // Fallback при пустых rect'ах Range.
      Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
      expect(measureSelectionBox(editor)).toEqual({
        left: 100,
        right: 140,
        top: 200,
        bottom: 260,
      });
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
      editor.destroy();
      host.remove();
    }
  });

  it('Ctrl+A на многоблочном документе, пустом поле и при repeat ведёт себя корректно; resolveSelectionTextBounds на пустом поле возвращает исходные границы (#1310)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'document' }),
      content: '',
      contentType: 'markdown',
    });
    try {
      const dom = editor.view.dom;
      // Пустой документ: нет inline-узлов → возвращаются исходные границы.
      expect(resolveSelectionTextBounds(editor.state.doc, 0, 2)).toEqual({ from: 0, to: 2 });

      // Ctrl+A на пустом поле идёт в ветку selectAll() без ошибок.
      const emptyEvt = new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyA',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      dom.dispatchEvent(emptyEvt);
      expect(emptyEvt.defaultPrevented).toBe(true);

      // Многоблочный документ (2 параграфа): Ctrl+A вызывает selectAll() целиком.
      editor.commands.setContent('Строка 1\n\nСтрока 2', { contentType: 'markdown' });
      const multiEvt = new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyA',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      dom.dispatchEvent(multiEvt);
      expect(multiEvt.defaultPrevented).toBe(true);
      expect(editor.state.selection.from).toBe(0);
      expect(editor.state.selection.to).toBe(editor.state.doc.content.size);

      // repeat: true гасит событие, не трогая текущее выделение.
      const repeatEvt = new KeyboardEvent('keydown', {
        key: 'a',
        code: 'KeyA',
        ctrlKey: true,
        repeat: true,
        bubbles: true,
        cancelable: true,
      });
      dom.dispatchEvent(repeatEvt);
      expect(repeatEvt.defaultPrevented).toBe(true);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('RichTextEditor без onCancelShortcut помечает свободный Escape на проброс, но не чужой defaultPrevented (#1311)', async () => {
    render(<RichTextEditor value="Текст" onChange={vi.fn()} testId="doc-esc" />);
    const editorEl = await screen.findByTestId('doc-esc');

    const freeEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    editorEl.dispatchEvent(freeEsc);
    expect(isEscapePassthrough(freeEsc)).toBe(true);

    const handledEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    handledEsc.preventDefault();
    editorEl.dispatchEvent(handledEsc);
    expect(isEscapePassthrough(handledEsc)).toBe(false);
  });
});
