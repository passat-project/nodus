// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyPasteOfferAction } from './rich-text-paste-actions.js';
import {
  createRichTextExtensions,
  handleSmartRichPaste,
  type PasteOffer,
} from './rich-text-extensions.js';

afterEach(() => {
  cleanup();
});

describe('Применение сырого Markdown со сложными блоками в chat-профиле (#2042)', () => {
  it('большой Markdown с ###, ---, вложенными списками, file:/// и чек-листами не стирает текст', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
    });
    try {
      const bigMarkdown = [
        'Сделал в отдельном рабочем дереве `D:\\Project\\AI\\nodus-2042`.',
        '',
        '### Что реализовано',
        '1. **Невидимое копирование** ([rich-text-clipboard.ts](file:///d:/code/file.ts)):',
        '   - В `text/plain` всегда **чистый текст**.',
        '   - Ссылка [на сайт](https://example.com) сохраняется.',
        '2. **Умная вставка**:',
        '   - Защита по кейсу смет `10. ...` сохранена.',
        '',
        '---',
        '',
        '### Где проверить',
        '- [x] Чек-лист пункт',
      ].join('\n');

      const preventDefault = vi.fn();
      const offers: PasteOffer[] = [];
      expect(
        handleSmartRichPaste(editor, { preventDefault }, bigMarkdown, '', {
          onOffer: (o) => offers.push(o),
        }),
      ).toBe(true);
      expect(offers).toHaveLength(1);
      expect(offers[0]!.kind).toBe('raw-markdown');

      expect(applyPasteOfferAction(editor, offers[0]!, 'apply-markdown')).toBe(true);
      const html = editor.getHTML();
      expect(html).toContain('<strong>Что реализовано</strong>');
      expect(html).toContain('<strong>Невидимое копирование</strong>');
      expect(html).toContain('<strong>чистый текст</strong>');
      expect(html).toContain('https://example.com');
      expect(html).not.toContain('file:///');
      expect(html).toContain('Чек-лист пункт');
      expect(editor.getText().length).toBeGreaterThan(100);
    } finally {
      editor.destroy();
      host.remove();
    }
  });
});
