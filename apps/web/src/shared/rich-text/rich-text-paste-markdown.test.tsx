// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyPasteOfferAction } from './rich-text-paste-actions.js';
import {
  createRichTextExtensions,
  RichTextPasteBar,
  useRichTextPasteOffer,
  type PasteOffer,
} from './rich-text-extensions.js';
import {
  handleSmartRichPaste,
  hasExternalRichFormatting,
  MAX_EXTERNAL_HTML_CHARS,
} from './rich-text-paste.js';

afterEach(() => {
  cleanup();
});

describe('Применение сырого Markdown, AppSec-границы и жизненный цикл плашки (#2042)', () => {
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

  it('отсекает обходы protocol-relative и управляющие символы (/\\t/, /%5c, /%2f) в ссылках Markdown', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
    });
    try {
      const md =
        '**Важно**: [злой 1](</\t/evil.com>) [злой 2](/%5cevil.com) [злой 3](/%2fevil.com) [хороший](/tasks/1)';
      const offers: PasteOffer[] = [];
      handleSmartRichPaste(editor, { preventDefault: vi.fn() }, md, '', {
        onOffer: (o) => offers.push(o),
      });
      expect(applyPasteOfferAction(editor, offers[0]!, 'apply-markdown')).toBe(true);
      const html = editor.getHTML();
      expect(html).not.toContain('evil.com');
      expect(html).toContain('href="/tasks/1"');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('устойчив к ReDoS и откатывается на plain при превышении MAX_EXTERNAL_HTML_CHARS', () => {
    const t0 = performance.now();
    expect(hasExternalRichFormatting('<a '.repeat(60_000))).toBe(false);
    expect(hasExternalRichFormatting('text-decoration '.repeat(12_500))).toBe(false);
    expect(hasExternalRichFormatting('<span>x</span>'.repeat(3_000))).toBe(false);
    expect(performance.now() - t0).toBeLessThan(2000);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
    });
    try {
      const hugeHtml = `<ul><li>${'x'.repeat(MAX_EXTERNAL_HTML_CHARS + 100)}</li></ul>`;
      const preventDefault = vi.fn();
      const onOffer = vi.fn();
      expect(
        handleSmartRichPaste(editor, { preventDefault }, 'Короткий текст', hugeHtml, { onOffer }),
      ).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(onOffer).not.toHaveBeenCalled();
      expect(editor.getText()).toBe('Короткий текст');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('useRichTextPasteOffer сбрасывает плашку при внешнем setContent(..., { emitUpdate: false })', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
    });
    let triggerShow: ((offer: PasteOffer) => void) | null = null;
    function Harness() {
      const state = useRichTextPasteOffer(editor);
      triggerShow = state.showOffer;
      return <RichTextPasteBar {...state.barProps} />;
    }
    try {
      render(<Harness />);
      act(() => {
        editor.commands.insertContent('**Привет**');
        triggerShow?.({ id: 1, kind: 'raw-markdown', from: 1, to: 11, plain: '**Привет**' });
      });
      expect(await screen.findByTestId('rt-paste-bar')).toBeTruthy();

      // Эмулируем очистку композера после отправки сообщения (emitUpdate: false).
      act(() => {
        editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      });
      expect(screen.queryByTestId('rt-paste-bar')).toBeNull();
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('однострочная вставка (Ctrl+Shift+V / «Только текст») в середине абзаца не рвёт строку и снимает марки', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '<p>Привет мир</p>',
    });
    try {
      editor.commands.setTextSelection(8);
      handleSmartRichPaste(editor, { preventDefault: vi.fn() }, 'срочно ', '', { plainOnly: true });
      expect(editor.getHTML()).toBe('<p>Привет срочно мир</p>');

      // Откат на «Только текст» после инлайн-форматирования не рвёт абзац и снимает <strong>.
      editor.commands.setContent('<p>Привет <strong>срочно</strong> мир</p>');
      expect(
        applyPasteOfferAction(
          editor,
          { id: 1, kind: 'external-rich', from: 8, to: 14, plain: 'срочно' },
          'plain',
        ),
      ).toBe(true);
      expect(editor.getHTML()).toBe('<p>Привет срочно мир</p>');

      // При пустом `offer.plain` действие `plain` безопасно отклоняется, не стирая документ.
      expect(
        applyPasteOfferAction(
          editor,
          { id: 2, kind: 'external-list', from: 1, to: 10, plain: '' },
          'plain',
        ),
      ).toBe(false);
    } finally {
      editor.destroy();
      host.remove();
    }
  });
});
