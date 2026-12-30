// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createRichTextExtensions } from './rich-text-extensions.js';

/** Короткая протяжка мышью в Chromium/WebView2 схлопывает выделение между
 *  `mouseup` и `click` (#2037): плагин запоминает его на `mouseup` и
 *  восстанавливает в `click`, чтобы первый символ заменил выделенный фрагмент. */

let editors: Editor[] = [];

function makeEditor(text = 'Прив1т'): Editor {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createRichTextExtensions({ profile: 'chat' }),
    content: text,
    contentType: 'markdown',
  });
  editors.push(editor);
  return editor;
}

function textNode(editor: Editor): Text {
  const paragraph = editor.view.dom.querySelector('p');
  const node = paragraph?.firstChild;
  if (!(node instanceof Text)) throw new Error('нет текстового узла редактора');
  return node;
}

function selectRange(editor: Editor, anchor: number, focus: number) {
  const text = textNode(editor);
  window.getSelection()!.setBaseAndExtent(text, anchor, text, focus);
}

function collapseTo(editor: Editor, offset: number) {
  const text = textNode(editor);
  window.getSelection()!.collapse(text, offset);
}

afterEach(() => {
  for (const editor of editors) editor.destroy();
  editors = [];
  document.body.innerHTML = '';
});

beforeAll(() => {
  // jsdom не реализует elementFromPoint, а ProseMirror зовёт его в mousedown.
  document.elementFromPoint = () => document.body;
});

describe('NodusKeepDragSelection — короткое выделение мышью (#2037)', () => {
  it('восстанавливает схлопнутое браузером выделение в click, ввод заменяет символ', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 4, 5); // «1» в «Прив1т»
    fireEvent.mouseUp(dom);
    collapseTo(editor, 5); // Chromium схлопнул выделение до click
    fireEvent.click(dom);

    expect(window.getSelection()?.toString()).toBe('1');
    expect(editor.state.selection.empty).toBe(false);
    expect(editor.state.selection.from).toBe(5);
    expect(editor.state.selection.to).toBe(6);

    editor.commands.insertContent('е');
    expect(editor.state.doc.textContent).toBe('Привет');
  });

  it('сохраняет обратное направление выделения (anchor → head)', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 5, 4); // протяжка справа налево
    fireEvent.mouseUp(dom);
    collapseTo(editor, 4);
    fireEvent.click(dom);

    const domSelection = window.getSelection()!;
    expect(domSelection.toString()).toBe('1');
    expect(domSelection.anchorOffset).toBe(5);
    expect(domSelection.focusOffset).toBe(4);
    expect(editor.state.selection.anchor).toBe(6);
    expect(editor.state.selection.head).toBe(5);
  });

  it('обычный клик без выделения оставляет каретку схлопнутой', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    fireEvent.mouseDown(dom, { button: 0, detail: 1 });
    collapseTo(editor, 5);
    fireEvent.mouseUp(dom);
    fireEvent.click(dom);

    const domSelection = window.getSelection()!;
    expect(domSelection.isCollapsed).toBe(true);
    expect(domSelection.anchorOffset).toBe(5);
  });

  it('обычный клик внутри существующего выделения схлопывает его (не восстанавливает)', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 1, 4); // «При» уже выделено
    fireEvent.mouseDown(dom, { button: 0, detail: 1, clientX: 50, clientY: 50 });
    fireEvent.mouseUp(dom, { clientX: 50, clientY: 50 }); // на mouseup выделение ещё прежнее
    collapseTo(editor, 2); // браузер/ProseMirror схлопнул выделение к месту клика
    fireEvent.click(dom);

    const domSelection = window.getSelection()!;
    expect(domSelection.isCollapsed).toBe(true);
    expect(domSelection.anchorOffset).toBe(2);
  });

  it('протяжка, начатая на существующем выделении и изменившая его, сохраняется', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 1, 2);
    fireEvent.mouseDown(dom, { button: 0, detail: 1, clientX: 50, clientY: 50 });
    selectRange(editor, 0, 3); // протяжка изменила выделение на «При»
    fireEvent.mouseUp(dom, { clientX: 58, clientY: 50 });
    collapseTo(editor, 3);
    fireEvent.click(dom);

    expect(window.getSelection()?.toString()).toBe('При');
  });

  it('новый mousedown сбрасывает сохранённое выделение', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 4, 5);
    fireEvent.mouseUp(dom);
    fireEvent.mouseDown(dom, { button: 0, detail: 1 });
    collapseTo(editor, 5);
    fireEvent.click(dom);

    expect(window.getSelection()?.isCollapsed).toBe(true);
    expect(editor.state.selection.empty).toBe(true);
  });

  it('длинное выделение, которое браузер не схлопнул, не меняется', () => {
    const editor = makeEditor();
    const dom = editor.view.dom;
    selectRange(editor, 0, 4);
    fireEvent.mouseUp(dom);
    fireEvent.click(dom);

    expect(window.getSelection()?.toString()).toBe('Прив');
  });
});
