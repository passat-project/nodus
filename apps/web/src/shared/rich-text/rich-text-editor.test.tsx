// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { RichTextBubbleMenu } from './rich-text-bubble-menu.js';
import {
  createRichTextExtensions,
  escapeLeadingPlusListLines,
  NODUS_BULLET_LIST_INPUT_REGEX,
} from './rich-text-extensions.js';
import { RichTextEditor } from './rich-text-editor.js';
import { RichTextView } from './rich-text-view.js';

// Полифил геометрии для ProseMirror scrollToSelection в jsdom.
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

describe('RichTextEditor (профиль document, #720)', () => {
  it('рендерит тулбар, исходный расширенный Markdown и вызывает onSubmitShortcut / onCancelShortcut', async () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    const onCancel = vi.fn();

    render(
      <RichTextEditor
        value={'**Заголовок** ++подчёркнуто++ {c:blue}синий{/c} {bg:yellow}маркер{/bg}'}
        onChange={onChange}
        onSubmitShortcut={onSubmit}
        onCancelShortcut={onCancel}
        ariaLabel="Описание задачи"
        testId="doc-editor"
      />,
    );

    const editorEl = await screen.findByTestId('doc-editor');
    await waitFor(() => {
      expect(editorEl.querySelector('strong')?.textContent).toBe('Заголовок');
      expect(editorEl.querySelector('u[data-rt-u]')?.textContent).toBe('подчёркнуто');
      expect(editorEl.querySelector('span[data-rt-color="blue"]')?.textContent).toBe('синий');
      expect(editorEl.querySelector('mark[data-rt-bg="yellow"]')?.textContent).toBe('маркер');
    });

    expect(screen.getByTestId('rt-toolbar-document')).toBeTruthy();

    fireEvent.keyDown(editorEl, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(editorEl, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('кнопки тулбара (B/I/U/S, списки, цитата, код, очистка) работают без ошибок и показывают счётчик лимита', async () => {
    const onChange = vi.fn();
    const longText = 'а'.repeat(92);

    render(
      <RichTextEditor
        value={longText}
        onChange={onChange}
        maxLength={100}
        ariaLabel="Описание"
        testId="doc-limit"
      />,
    );

    await screen.findByTestId('doc-limit');
    expect(screen.getByText('92 / 100')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.richText.bold }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.italic }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.underline }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.strike }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.bulletList }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.orderedList }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.taskList }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.blockquote }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.heading2 }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.heading3 }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.horizontalRule }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.clearFormatting }));
  });

  it('палитра цветов и поповер ссылки открываются и применяются', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value="Текст" onChange={onChange} testId="doc-popovers" />);

    await screen.findByTestId('doc-popovers');

    // Открываем палитру цветов и выбираем красный текст + жёлтый маркер + сбросы.
    fireEvent.click(screen.getByRole('button', { name: ui.richText.colorMenu }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `${ui.richText.textColorHeading}: ${ui.richText.colors.red}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.richText.colorMenu }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `${ui.richText.highlightHeading}: ${ui.richText.colors.yellow}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.richText.colorMenu }));
    fireEvent.click(await screen.findByRole('button', { name: ui.richText.colorDefault }));
    fireEvent.click(screen.getByRole('button', { name: ui.richText.colorMenu }));
    fireEvent.click(await screen.findByRole('button', { name: ui.richText.highlightNone }));

    // Открываем поповер ссылки и проверяем валидацию небезопасного протокола + Enter.
    fireEvent.click(screen.getByRole('button', { name: ui.richText.link }));
    const input = await screen.findByPlaceholderText(ui.richText.linkPrompt);
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: ui.richText.linkApply }));
    expect(await screen.findByText(ui.richText.linkInvalid)).toBeTruthy();

    fireEvent.change(input, { target: { value: 'https://nodus.by' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByPlaceholderText(ui.richText.linkPrompt)).toBeNull());
  });

  it('RichTextBubbleMenu рендерится на выделении и применяет марки + round-trip Markdown', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'document' }),
      content: 'Выделенный фрагмент текста',
      contentType: 'markdown',
    });
    try {
      editor.commands.setTextSelection({ from: 1, to: 11 });
      vi.spyOn(editor, 'isFocused', 'get').mockReturnValue(true);
      vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({
        top: 120,
        bottom: 140,
        left: 200,
        right: 260,
      });

      render(<RichTextBubbleMenu editor={editor} showHeadings />);
      expect(screen.getByTestId('rt-bubble-menu')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: ui.richText.bold }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.italic }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.underline }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.strike }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.inlineCode }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.heading2 }));
      fireEvent.click(screen.getByRole('button', { name: ui.richText.heading3 }));

      // Проверяем команды марок Nodus и сериализацию Markdown.
      editor.commands.setContent('Фрагмент', { contentType: 'markdown' });
      editor.commands.selectAll();
      editor.commands.setUnderline();
      editor.commands.setTextColor('green');
      editor.commands.setHighlight('purple');
      const md = editor.getMarkdown();
      expect(md).toContain('++');
      expect(md).toContain('{c:green}');
      expect(md).toContain('{bg:purple}');

      // Снятие марок возвращает чистый текст.
      editor.commands.selectAll();
      editor.commands.unsetUnderline();
      editor.commands.unsetTextColor();
      editor.commands.unsetHighlight();
      expect(editor.getMarkdown().trim()).toBe('Фрагмент');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('защита Tiptap от HTML-инъекции NodusMention, /\\-ссылок и DoS на вложенных/незакрытых тегах', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
      contentType: 'markdown',
    });
    try {
      // 1. Вставка поддельного HTML data-rt-mention-id не создаёт токен @all и фишинг-ссылку.
      editor.commands.setContent(
        '<p>Смотри <span data-rt-mention-id="all) [Срочный](https://evil.example/phish" data-rt-mention-label="Отчёт">Отчёт</span></p>',
      );
      const mdFromBadId = editor.getMarkdown();
      expect(mdFromBadId).not.toContain('user:all');
      expect(mdFromBadId).not.toContain('evil.example');

      // 2. Закрывающая скобка ] в data-rt-mention-label санитизируется.
      editor.commands.setContent(
        '<p><span data-rt-mention-id="all" data-rt-mention-label="Иван](https://evil.example) [x">Иван</span></p>',
      );
      expect(editor.getMarkdown()).not.toContain('](https://evil.example)');

      // 3. Глубокая вложенность, незакрытые теги и хвост с одним закрывающим парсятся за O(N).
      const t0 = performance.now();
      editor.commands.setContent('{c:red}'.repeat(3000) + 'x' + '{/c}'.repeat(3000), {
        contentType: 'markdown',
      });
      editor.commands.setContent('{c:red}'.repeat(14_000) + '{/c}', { contentType: 'markdown' });
      editor.commands.setContent('++a '.repeat(25_000) + '\n++b++', { contentType: 'markdown' });
      editor.commands.setContent('==a '.repeat(25_000) + '\n==b==', { contentType: 'markdown' });
      expect(performance.now() - t0).toBeLessThan(3000);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('NodusFormattingShortcuts применяет Ctrl+B/I/U/E/Shift+S и Undo/Redo на русской раскладке (#1308)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: 'Привет',
      contentType: 'markdown',
    });
    try {
      const dom = editor.view.dom;
      const press = (init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        dom.dispatchEvent(event);
        return event;
      };

      editor.commands.selectAll();
      // Русская раскладка: клавиша B = 'и', I = 'ш', U = 'г', S = 'ы', E = 'у'.
      expect(press({ key: 'и', code: 'KeyB', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('bold')).toBe(true);

      expect(press({ key: 'ш', code: 'KeyI', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('italic')).toBe(true);

      expect(press({ key: 'г', code: 'KeyU', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('underline')).toBe(true);

      // Автоповтор (`repeat: true`) гасит браузерный хоткей, но не сбрасывает марку обратно.
      expect(press({ key: 'г', code: 'KeyU', ctrlKey: true, repeat: true }).defaultPrevented).toBe(
        true,
      );
      expect(editor.isActive('underline')).toBe(true);

      expect(
        press({ key: 'Ы', code: 'KeyS', ctrlKey: true, shiftKey: true }).defaultPrevented,
      ).toBe(true);
      expect(editor.isActive('strike')).toBe(true);

      // Ctrl+E включает инлайн-код (сначала снимем конфликтующие марки, затем применим код).
      editor.commands.unsetAllMarks();
      expect(press({ key: 'у', code: 'KeyE', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('code')).toBe(true);

      // AltGr (ctrlKey + altKey) не перехватывается.
      expect(press({ key: 'и', code: 'KeyB', ctrlKey: true, altKey: true }).defaultPrevented).toBe(
        false,
      );

      // Русская раскладка Undo (Ctrl+я) / Redo (Ctrl+н) откатывает и возвращает инлайн-код.
      expect(press({ key: 'я', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('code')).toBe(false);
      expect(press({ key: 'н', code: 'KeyY', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(editor.isActive('code')).toBe(true);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('NodusBulletList оставляет «+ » текстом (как в Slack), а «- » и «* » создают список (#1753)', () => {
    expect(NODUS_BULLET_LIST_INPUT_REGEX.test('- ')).toBe(true);
    expect(NODUS_BULLET_LIST_INPUT_REGEX.test('* ')).toBe(true);
    expect(NODUS_BULLET_LIST_INPUT_REGEX.test('+ ')).toBe(false);

    // Экранирование ведущего плюса работает и внутри цитат, но не трогает `++`, середину строки и fenced-блоки кода.
    expect(escapeLeadingPlusListLines('+ ещё момент')).toBe('\\+ ещё момент');
    expect(escapeLeadingPlusListLines('  + с отступом')).toBe('  \\+ с отступом');
    expect(escapeLeadingPlusListLines('> + ещё момент')).toBe('> \\+ ещё момент');
    expect(escapeLeadingPlusListLines('> > + вложенная цитата')).toBe('> > \\+ вложенная цитата');
    expect(escapeLeadingPlusListLines('++подчёркнуто++')).toBe('++подчёркнуто++');
    expect(escapeLeadingPlusListLines('a + b')).toBe('a + b');
    expect(escapeLeadingPlusListLines('```\n+ внутри кода\n```')).toBe('```\n+ внутри кода\n```');

    // Round-trip: RichTextView рендерит `\+ ещё момент` обычным абзацем без точки и слэша.
    const { container } = render(
      <RichTextView markdown={escapeLeadingPlusListLines('+ ещё момент')} density="chat" />,
    );
    expect(container.querySelector('ul')).toBeNull();
    expect(container.textContent).toBe('+ ещё момент');

    // В цитате `+ ещё момент` также остаётся абзацем без маркированного списка.
    const quote = render(
      <RichTextView markdown={escapeLeadingPlusListLines('> + ещё момент')} density="chat" />,
    );
    expect(quote.container.querySelector('blockquote ul')).toBeNull();
    expect(quote.container.querySelector('blockquote p')?.textContent).toBe('+ ещё момент');

    // Повторная загрузка в Tiptap также остаётся абзацем без слэша.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: escapeLeadingPlusListLines('+ ещё момент'),
      contentType: 'markdown',
    });
    try {
      expect(editor.isActive('bulletList')).toBe(false);
      expect(editor.getText()).toBe('+ ещё момент');
    } finally {
      editor.destroy();
      host.remove();
    }
  });
});
