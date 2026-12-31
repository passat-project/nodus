// @vitest-environment jsdom
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRichTextExtensions } from './rich-text-extensions.js';
import {
  handleSmartRichPaste,
  preloadSmartPasteEngine,
  resetSmartPasteEngineForTests,
} from './rich-text-paste-bridge.js';
import type { PasteOffer } from './rich-text-paste.js';

afterEach(() => {
  resetSmartPasteEngineForTests();
  vi.restoreAllMocks();
});

/** Создаёт живой редактор Tiptap для проверки холодного и прогретого путей `rich-text-paste-bridge`. */
function mountEditor() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createRichTextExtensions({ profile: 'chat' }),
    editorProps: { handleScrollToSelection: () => true },
    content: '',
  });
  return {
    editor,
    cleanup: () => {
      editor.destroy();
      host.remove();
    },
  };
}

describe('rich-text-paste-bridge (#2042)', () => {
  it('пропускает родной Nodus HTML и обычный текст без загрузки ленивого чанка', () => {
    const { editor, cleanup } = mountEditor();
    try {
      const prevent = vi.fn();
      expect(
        handleSmartRichPaste(
          editor,
          { preventDefault: prevent },
          'жирный',
          '<span data-nodus-rich="1"><strong>жирный</strong></span>',
        ),
      ).toBe(false);
      expect(
        handleSmartRichPaste(editor, { preventDefault: prevent }, 'просто обычный текст', ''),
      ).toBe(false);
      expect(prevent).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it('на холодном пути очищает внешнюю HTML-таблицу через ленивый движок (защита от <o:p> и XSS)', async () => {
    const { editor, cleanup } = mountEditor();
    try {
      const prevent = vi.fn();
      expect(
        handleSmartRichPaste(
          editor,
          { preventDefault: prevent },
          'a\tb',
          '<table><tr><td>a<o:p>&nbsp;</o:p></td><td>b<script>evil()</script></td></tr></table>',
        ),
      ).toBe(true);
      expect(prevent).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        expect(editor.getHTML()).toContain('<table');
      });
      expect(editor.getText()).toContain('a');
      expect(editor.getText()).toContain('b');
      expect(editor.getText()).not.toContain('\u00A0');
      expect(editor.getHTML()).not.toContain('evil');
    } finally {
      cleanup();
    }
  });

  it('синхронно вставляет plain при Ctrl+Shift+V даже на холодном пути и чистит невидимый мусор Office', () => {
    const { editor, cleanup } = mountEditor();
    try {
      const prevent = vi.fn();
      expect(
        handleSmartRichPaste(
          editor,
          { preventDefault: prevent },
          '\uFEFF10.\u00A0Смета\u200B\u00AD',
          '<ol start="10"><li><b>Смета</b></li></ol>',
          { plainOnly: true },
        ),
      ).toBe(true);
      expect(prevent).toHaveBeenCalledTimes(1);
      expect(editor.getText()).toBe('10. Смета');
    } finally {
      cleanup();
    }
  });

  it('на холодном пути лениво подгружает движок для внешнего списка и показывает плашку', async () => {
    const { editor, cleanup } = mountEditor();
    try {
      const prevent = vi.fn();
      const offers: PasteOffer[] = [];
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault: prevent },
        '10. Пункт',
        '<ol start="10"><li><strong>Пункт</strong></li></ol>',
        { onOffer: (offer) => offers.push(offer) },
      );
      expect(handled).toBe(true);
      expect(prevent).toHaveBeenCalledTimes(1);

      await vi.waitFor(() => {
        expect(offers).toHaveLength(1);
      });
      expect(offers[0]!.kind).toBe('external-list');
      expect(editor.getText()).toContain('10. Пункт');
    } finally {
      cleanup();
    }
  });

  it('на холодном пути вставляет plain при ложном хинте Markdown (не теряет текст после preventDefault)', async () => {
    const { editor, cleanup } = mountEditor();
    try {
      const prevent = vi.fn();
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault: prevent },
        'незакрытые ** звёздочки без пары',
        '',
      );
      expect(handled).toBe(true);
      await vi.waitFor(() => {
        expect(editor.getText()).toBe('незакрытые ** звёздочки без пары');
      });
    } finally {
      cleanup();
    }
  });

  it('после прогрева preloadSmartPasteEngine выполняет вставку синхронно', async () => {
    await preloadSmartPasteEngine();
    const { editor, cleanup } = mountEditor();
    try {
      const offers: PasteOffer[] = [];
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '**Важно** проверить',
        '',
        { onOffer: (offer) => offers.push(offer) },
      );
      expect(handled).toBe(true);
      expect(offers).toHaveLength(1);
      expect(offers[0]!.kind).toBe('raw-markdown');
      expect(editor.getText()).toBe('**Важно** проверить');
    } finally {
      cleanup();
    }
  });
});
