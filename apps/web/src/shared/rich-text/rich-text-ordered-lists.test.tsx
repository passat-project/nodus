// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  handleSmartRichPaste,
  NodusOrderedList,
} from './rich-text-extensions.js';
import { normalizeExternalListHtml, sanitizeExternalHtml } from './rich-text-paste-normalize.js';
import { registerPasteNormalizer } from './rich-text-paste.js';
import { handleRichChatKeyDown } from '../chat/rich-chat-keydown.js';
import { RichTextView } from './rich-text-view.js';

registerPasteNormalizer({ normalizeExternalListHtml, sanitizeExternalHtml });

afterEach(() => {
  cleanup();
});

describe('Нумерованные списки, экранирование абзацев и <ol start> (#2005)', () => {
  it('автосписок отключён, 10./11./1) остаются текстом после отправки и правки, а <ol start> сохраняется', () => {
    expect(
      (
        NodusOrderedList as unknown as { config: { addInputRules: () => unknown[] } }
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
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'ОТСЮДА' },
              { type: 'hardBreak' },
              { type: 'text', text: '10. 1257-ССР-1 ОС-2.1и 25.11 в.2' },
              { type: 'hardBreak' },
              { type: 'text', text: 'смету 227 (новую)' },
            ],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'и объектную смету взамен предыдущей' },
              { type: 'hardBreak' },
              { type: 'text', text: '11. ВОС-1 25.11' },
              { type: 'hardBreak' },
              { type: 'text', text: '1) доп. позиция' },
            ],
          },
        ],
      },
    });
    try {
      const serialized = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
      expect(serialized).toContain('10\\. 1257-ССР-1 ОС-2.1и 25.11 в.2');
      expect(serialized).toContain('11\\. ВОС-1 25.11');
      expect(serialized).toContain('1\\) доп. позиция');

      const rendered = render(<RichTextView markdown={serialized} density="chat" />);
      expect(rendered.container.querySelector('ol')).toBeNull();
      expect(rendered.container.textContent).toContain('10. 1257-ССР-1 ОС-2.1и 25.11 в.2');
      expect(rendered.container.textContent).toContain('11. ВОС-1 25.11');
      expect(rendered.container.textContent).toContain('1) доп. позиция');
      expect(rendered.container.textContent).not.toContain('\\');
      rendered.unmount();

      // Повторное редактирование не превращает строки в <ol> и не накапливает слэши.
      editor.commands.setContent(escapeRichTextMarkers(serialized, 'chat'), {
        contentType: 'markdown',
        emitUpdate: false,
      });
      expect(editor.getHTML()).not.toContain('<ol');
      expect(editor.getText()).toContain('10. 1257-ССР-1 ОС-2.1и 25.11 в.2');
      const reSerialized = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
      expect(reSerialized).not.toContain('\\\\');

      // Настоящий нумерованный список с 10. сохраняет атрибут start="10".
      const orderedView = render(
        <RichTextView markdown={'10. Первый пункт\n11. Второй пункт'} density="chat" />,
      );
      const ol = orderedView.container.querySelector('ol');
      expect(ol).not.toBeNull();
      expect(ol?.getAttribute('start')).toBe('10');
      orderedView.unmount();

      // Одиночное «10.» без текста в старом сообщении остаётся видимым.
      const bareView = render(<RichTextView markdown="10." density="chat" />);
      expect(bareView.container.querySelector('ol')).toBeNull();
      expect(bareView.container.textContent).toBe('10.');
      bareView.unmount();
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('handleSmartRichPaste вставляет внешний HTML-список как обычный текст без <ol>/<ul>', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
    });
    try {
      const preventDefault = vi.fn();
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault },
        '10. 1257-ССР-1\n11. ВОС-1',
        '<ol start="10"><li>1257-ССР-1</li><li>ВОС-1</li></ol>',
      );
      expect(handled).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(editor.getHTML()).not.toContain('<ol');
      expect(editor.getText()).toContain('10. 1257-ССР-1');
      expect(editor.getText()).toContain('11. ВОС-1');

      // Внутренний ProseMirror-копипаст с data-pm-slice не перехватывается.
      const preventInternal = vi.fn();
      expect(
        handleSmartRichPaste(
          editor,
          { preventDefault: preventInternal },
          '1. Пункт',
          '<ol data-pm-slice="1 1 []"><li>Пункт</li></ol>',
        ),
      ).toBe(false);
      expect(preventInternal).not.toHaveBeenCalled();
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('Ctrl+Enter после ссылки использует тот же setHardBreak, что и Shift+Enter, и не тянет ссылку на новую строку (#2005)', () => {
    const runCase = (withOnHardBreak: boolean) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const editor = new Editor({
        element: host,
        extensions: createRichTextExtensions({ profile: 'chat' }),
        content: '<p><a href="https://example.com">https://example.com</a></p>',
      });
      try {
        editor.commands.focus('end');
        const evt = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true });
        const handled = handleRichChatKeyDown(editor.view, evt, {
          focusId: 'conv-1',
          onSubmit: vi.fn(),
          ...(withOnHardBreak ? { onHardBreak: () => void editor.commands.setHardBreak() } : {}),
          hasReply: false,
          hasEdit: false,
          pendingForward: false,
          mention: {
            open: false,
            count: 0,
            active: 0,
            setActive: vi.fn(),
            pick: vi.fn(),
            dismiss: vi.fn(),
          },
        });
        expect(handled).toBe(true);
        expect(evt.defaultPrevented).toBe(true);
        // После переноса ввод текста должен идти без марки `link`.
        editor.commands.insertContent('Обычный текст');
        const links = Array.from(editor.view.dom.querySelectorAll('a'));
        expect(links).toHaveLength(1);
        expect(links[0]?.textContent).toBe('https://example.com');
        expect(editor.view.dom.textContent).toContain('Обычный текст');
        expect(editor.isActive('link')).toBe(false);
      } finally {
        editor.destroy();
        host.remove();
      }
    };

    runCase(true);
    runCase(false);
  });
});
