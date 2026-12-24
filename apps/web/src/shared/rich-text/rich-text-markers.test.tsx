// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  NodusBulletList,
} from './rich-text-extensions.js';
import { RichTextEditor } from './rich-text-editor.js';
import { RichTextView } from './rich-text-view.js';

// Полифил для `RichTextEditor` в jsdom (getClientRects у Range/Element отсутствует).
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
}

afterEach(() => {
  cleanup();
});

describe('Ведущие символы # и + в Markdown-редакторах (#1790)', () => {
  it('escapeRichTextMarkers экранирует + и неподдерживаемые заголовки по профилю', () => {
    expect(escapeRichTextMarkers('+ Пункт', 'chat')).toBe('\\+ Пункт');
    expect(escapeRichTextMarkers('+ Пункт', 'document')).toBe('\\+ Пункт');
    expect(escapeRichTextMarkers('#', 'chat')).toBe('\\#');
    expect(escapeRichTextMarkers('##', 'chat')).toBe('\\##');
    expect(escapeRichTextMarkers('#', 'document')).toBe('\\#');
    expect(escapeRichTextMarkers('-', 'chat')).toBe('\\-');
    expect(escapeRichTextMarkers('+', 'chat')).toBe('\\+');
    expect(escapeRichTextMarkers('*', 'chat')).toBe('\\*');
    expect(escapeRichTextMarkers('-  ', 'document')).toBe('\\-  ');
    expect(escapeRichTextMarkers('- Пункт', 'chat')).toBe('- Пункт');
    expect(escapeRichTextMarkers('* Пункт', 'chat')).toBe('* Пункт');
    for (const line of ['# H1', '## H2', '### H3', '#### H4']) {
      expect(escapeRichTextMarkers(line, 'chat')).toBe(`\\${line}`);
    }
    expect(escapeRichTextMarkers('# H1', 'document')).toBe('\\# H1');
    expect(escapeRichTextMarkers('## H2', 'document')).toBe('## H2');
    expect(escapeRichTextMarkers('### H3', 'document')).toBe('### H3');
    expect(escapeRichTextMarkers('#### H4', 'document')).toBe('\\#### H4');
    expect(escapeRichTextMarkers('> # В цитате', 'chat')).toBe('> \\# В цитате');
    expect(escapeRichTextMarkers('> \\# Уже экранировано', 'chat')).toBe('> \\# Уже экранировано');
    expect(escapeRichTextMarkers('```\n# Код\n+ Код\n```', 'chat')).toBe('```\n# Код\n+ Код\n```');
  });

  it('чат: строки # и + переживают загрузку, правку и повторную загрузку без потери', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const source = ['# Заголовок', '', '+ Плюс', '', '- Минус', '', '## Второй'].join('\n');
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: escapeRichTextMarkers(source, 'chat'),
      contentType: 'markdown',
    });
    try {
      const html = editor.getHTML();
      expect(html).not.toContain('<h1');
      expect(html).not.toContain('<h2');
      expect(html).toContain('# Заголовок');
      expect(html).toContain('+ Плюс');
      expect(html).toContain('## Второй');
      expect(html).toContain('<li><p>Минус</p></li>');
      expect(html).not.toContain('<li><p>Плюс</p></li>');

      const serialized = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
      expect(serialized).toContain('\\# Заголовок');
      expect(serialized).toContain('\\+ Плюс');
      expect(serialized).toContain('\\## Второй');
      expect(serialized).toContain('- Минус');

      editor.commands.setContent(serialized, { contentType: 'markdown', emitUpdate: false });
      expect(editor.getText()).toContain('# Заголовок');
      expect(editor.getText()).toContain('+ Плюс');
      expect(editor.getText()).toContain('## Второй');
      expect(editor.getText()).toContain('Минус');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('документ: H1/H4+ и + остаются текстом, H2–H3 — заголовками', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const source = [
      '# H1',
      '',
      '## H2',
      '',
      '### H3',
      '',
      '#### H4',
      '',
      '+ Плюс',
      '',
      '- Минус',
    ].join('\n');
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'document' }),
      content: escapeRichTextMarkers(source, 'document'),
      contentType: 'markdown',
    });
    try {
      const html = editor.getHTML();
      expect(html).not.toContain('<h1');
      expect(html).toContain('<h2>H2</h2>');
      expect(html).toContain('<h3>H3</h3>');
      expect(html).toContain('# H1');
      expect(html).toContain('#### H4');
      expect(html).toContain('+ Плюс');
      expect(html).toContain('<li><p>Минус</p></li>');
      expect(html).not.toContain('<li><p>Плюс</p></li>');

      const serialized = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'document');
      expect(serialized).toContain('\\# H1');
      expect(serialized).toContain('## H2');
      expect(serialized).toContain('### H3');
      expect(serialized).toContain('\\#### H4');
      expect(serialized).toContain('\\+ Плюс');
      expect(serialized).toContain('- Минус');

      editor.commands.setContent(serialized, { contentType: 'markdown', emitUpdate: false });
      expect(editor.getText()).toContain('# H1');
      expect(editor.getText()).toContain('H2');
      expect(editor.getText()).toContain('#### H4');
      expect(editor.getText()).toContain('+ Плюс');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('RichTextEditor показывает # и + из значения без потери и без заголовка H1', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor
        value={'# Заголовок\n\n+ Плюс'}
        onChange={onChange}
        ariaLabel="Описание"
        testId="doc-markers"
      />,
    );
    const editorEl = await screen.findByTestId('doc-markers');
    await waitFor(() => expect(editorEl.textContent).toContain('# Заголовок'));
    expect(editorEl.textContent).toContain('+ Плюс');
    expect(editorEl.querySelector('h1')).toBeNull();
    expect(editorEl.querySelector('ul')).toBeNull();
  });

  it('RichTextView рендерит экранированные ведущие - * + # текстом, а не списком/заголовком (#1790)', () => {
    const { container } = render(
      <RichTextView
        markdown={'\\- Минус\n\n\\* Звёздочка\n\n\\+ Плюс\n\n\\# Решётка'}
        density="chat"
      />,
    );
    expect(container.querySelector('ul')).toBeNull();
    expect(container.querySelector('h1')).toBeNull();
    expect(container.textContent).toContain('- Минус');
    expect(container.textContent).toContain('* Звёздочка');
    expect(container.textContent).toContain('+ Плюс');
    expect(container.textContent).toContain('# Решётка');
  });

  it('одиночные #, -, + и * не превращаются в пустой заголовок/пункт списка и остаются видимыми (#1790)', () => {
    for (const symbol of ['#', '-', '+', '*']) {
      const view = render(<RichTextView markdown={symbol} density="chat" />);
      expect(view.container.querySelector('h1')).toBeNull();
      expect(view.container.querySelector('ul')).toBeNull();
      expect(view.container.textContent).toBe(symbol);
      view.unmount();
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '#' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '-' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '+' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '*' }] },
        ],
      },
    });
    try {
      const serialized = editor.getMarkdown().trimEnd();
      expect(serialized).toContain('\\#');
      expect(serialized).toContain('\\-');
      expect(serialized).toContain('\\+');
      expect(serialized).toContain('\\*');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('автосписок отключён, абзац экранирует - * + #, а явный bulletList остаётся списком (#1790)', () => {
    expect(
      (
        NodusBulletList as unknown as { config: { addInputRules: () => unknown[] } }
      ).config.addInputRules(),
    ).toEqual([]);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '- Минус' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '* Звёздочка' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '+ Плюс' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '# Решётка' }] },
        ],
      },
    });
    try {
      const serialized = editor.getMarkdown().trimEnd();
      expect(serialized).toContain('\\- Минус');
      expect(serialized).toContain('\\* Звёздочка');
      expect(serialized).toContain('\\+ Плюс');
      expect(serialized).toContain('\\# Решётка');

      editor.commands.setContent(serialized, { contentType: 'markdown', emitUpdate: false });
      expect(editor.getHTML()).not.toContain('<ul');
      expect(editor.getHTML()).not.toContain('<h1');
      expect(editor.getText()).toContain('- Минус');
      expect(editor.getText()).toContain('* Звёздочка');
      expect(editor.getText()).toContain('+ Плюс');
      expect(editor.getText()).toContain('# Решётка');

      // Явный список (кнопка панели / готовый Markdown) не экранируется и остаётся списком.
      editor.commands.setContent('- Пункт списка', { contentType: 'markdown', emitUpdate: false });
      expect(editor.getHTML()).toContain('<li><p>Пункт списка</p></li>');
      expect(editor.getMarkdown().trim()).toBe('- Пункт списка');
    } finally {
      editor.destroy();
      host.remove();
    }
  });
});
