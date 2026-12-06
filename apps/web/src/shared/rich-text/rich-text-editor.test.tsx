// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { RichTextEditor } from './rich-text-editor.js';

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

    // Открываем палитру цветов и выбираем красный текст + жёлтый маркер.
    fireEvent.click(screen.getByRole('button', { name: ui.richText.colorMenu }));
    const redBtn = await screen.findByRole('button', {
      name: `${ui.richText.textColorHeading}: ${ui.richText.colors.red}`,
    });
    fireEvent.click(redBtn);

    // Открываем поповер ссылки и проверяем валидацию небезопасного протокола.
    fireEvent.click(screen.getByRole('button', { name: ui.richText.link }));
    const input = await screen.findByPlaceholderText(ui.richText.linkPrompt);
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(screen.getByRole('button', { name: ui.richText.linkApply }));
    expect(await screen.findByText(ui.richText.linkInvalid)).toBeTruthy();

    fireEvent.change(input, { target: { value: 'https://nodus.by' } });
    fireEvent.click(screen.getByRole('button', { name: ui.richText.linkApply }));
  });
});
