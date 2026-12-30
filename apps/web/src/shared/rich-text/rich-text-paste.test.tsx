// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { isNodusClipboardHtml, wrapNodusClipboardHtml } from './rich-text-clipboard.js';
import { applyPasteOfferAction } from './rich-text-paste-actions.js';
import {
  flattenExternalHtmlLists,
  normalizeExternalListHtml,
  sanitizeExternalHtml,
} from './rich-text-paste-normalize.js';
import {
  handleSmartRichPaste,
  hasExplicitMarkdownFormatting,
  registerPasteNormalizer,
  type PasteOffer,
} from './rich-text-paste.js';
import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  RichTextPasteBar,
} from './rich-text-extensions.js';

registerPasteNormalizer({ normalizeExternalListHtml, sanitizeExternalHtml });
import { RichTextView } from './rich-text-view.js';

afterEach(() => {
  cleanup();
});

/** Создаёт живой экземпляр Tiptap-редактора в jsdom для тестов копирования-вставки. */
function mountEditor(profile: 'chat' | 'document' = 'chat', content = '') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createRichTextExtensions({ profile }),
    content,
  });
  return {
    editor,
    cleanup: () => {
      editor.destroy();
      host.remove();
    },
  };
}

describe('Умная вставка и двухканальное копирование Nodus (#2042)', () => {
  it('wrapNodusClipboardHtml ставит data-nodus-rich="1" (div для блоков, span для инлайна) идемпотентно', () => {
    const inline = wrapNodusClipboardHtml('<strong>Жирный</strong>');
    expect(inline).toBe('<span data-nodus-rich="1"><strong>Жирный</strong></span>');
    expect(wrapNodusClipboardHtml(inline)).toBe(inline);
    expect(isNodusClipboardHtml(inline)).toBe(true);

    const block = wrapNodusClipboardHtml('<p>Текст</p><ul><li>Пункт</li></ul>');
    expect(block).toBe('<div data-nodus-rich="1"><p>Текст</p><ul><li>Пункт</li></ul></div>');
    expect(isNodusClipboardHtml(block)).toBe(true);
  });

  it('RichTextView onCopy кладёт чистый text/plain и безопасный HTML с data-nodus-rich="1"', () => {
    const { container } = render(
      <RichTextView
        markdown={'**Важно**: ++проверить++ и *курсив*\n\n10. Пункт A\n11. Пункт B'}
        density="chat"
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(root);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const setData = vi.fn();
    fireEvent.copy(root, { clipboardData: { setData } });

    expect(setData).toHaveBeenCalledWith('text/plain', expect.stringContaining('Важно'));
    const htmlCall = setData.mock.calls.find(([type]) => type === 'text/html');
    expect(htmlCall).toBeTruthy();
    const copiedHtml = htmlCall![1] as string;
    expect(copiedHtml).toContain('data-nodus-rich="1"');
    expect(copiedHtml).toContain('<strong>Важно</strong>');
    expect(copiedHtml).toContain('<u data-rt-u="">проверить</u>');
    expect(copiedHtml).toContain('<em>курсив</em>');
    expect(copiedHtml).toContain('<ol start="10">');
  });

  it('родной буфер Nodus (с data-nodus-rich) пропускается в Tiptap со всеми стилями и списками без плашки', () => {
    const { editor, cleanup: dispose } = mountEditor('chat');
    try {
      const preventDefault = vi.fn();
      const onOffer = vi.fn();
      const nodusHtml = wrapNodusClipboardHtml(
        '<p><strong>Жирный</strong> <u data-rt-u="">подчёркнутый</u> <em>курсив</em></p><ul><li>Пункт</li></ul>',
      );
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault },
        'Жирный подчёркнутый курсив\nПункт',
        nodusHtml,
        { onOffer },
      );
      // Возвращаем false — отдаём штатному Tiptap без перехвата и без плашки.
      expect(handled).toBe(false);
      expect(preventDefault).not.toHaveBeenCalled();
      expect(onOffer).not.toHaveBeenCalled();

      // Проверяем, что штатная вставка этого HTML в Tiptap сохраняет и инлайн-марки, и список.
      editor.chain().focus().insertContent(nodusHtml).run();
      const html = editor.getHTML();
      expect(html).toContain('<strong>Жирный</strong>');
      expect(html).toContain('<u data-rt-u="">подчёркнутый</u>');
      expect(html).toContain('<em>курсив</em>');
      expect(html).toContain('<ul>');
    } finally {
      dispose();
    }
  });

  it('инлайн-фрагмент из Nodus вставляется в середину абзаца без разрыва строки', () => {
    const { editor, cleanup: dispose } = mountEditor('chat', '<p>Привет мир</p>');
    try {
      editor.commands.setTextSelection(8);
      const inlineHtml = wrapNodusClipboardHtml('<strong>срочно</strong>');
      editor.chain().focus().insertContent(inlineHtml).run();
      // Вставка остаётся в том же единственном абзаце без создания нового `<p>`.
      expect(editor.getHTML()).toBe('<p>Привет <strong>срочно</strong>мир</p>');
    } finally {
      dispose();
    }
  });

  it('внешний HTML-список (кейс Word / смет 10. 1257-ССР) не становится <ol>, но сохраняет 10./11. и жирный/курсив/подчёркивание', () => {
    const { editor, cleanup: dispose } = mountEditor('chat');
    try {
      const preventDefault = vi.fn();
      const offers: PasteOffer[] = [];
      const wordHtml = [
        '<p><strong>ОТСЮДА</strong></p>',
        '<ol start="10">',
        '<li><strong>1257-ССР-1</strong> ОС-2.1и <em>25.11</em></li>',
        '<li><u style="text-decoration: underline">ВОС-1</u> <a href="https://example.com">смета</a></li>',
        '</ol>',
        '<script>evil()</script>',
      ].join('');
      const plain = 'ОТСЮДА\n10. 1257-ССР-1 ОС-2.1и 25.11\n11. ВОС-1 смета';

      const handled = handleSmartRichPaste(editor, { preventDefault }, plain, wordHtml, {
        onOffer: (o) => offers.push(o),
      });
      expect(handled).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);

      const editorHtml = editor.getHTML();
      // Автосписок НЕ создан!
      expect(editorHtml).not.toContain('<ol');
      expect(editorHtml).not.toContain('<ul');
      // Номера 10. и 11. И всё форматирование внутри сохранены!
      expect(editorHtml).toContain('<strong>ОТСЮДА</strong>');
      expect(editorHtml).toContain('10. <strong>1257-ССР-1</strong>');
      expect(editorHtml).toContain('<em>25.11</em>');
      expect(editorHtml).toContain('11. <u data-rt-u="">ВОС-1</u>');
      expect(editorHtml).toContain('https://example.com');
      expect(editorHtml).not.toContain('evil');

      // После сериализации в Markdown номера 10. и 11. экранированы и НЕ превращаются в <ol> при просмотре!
      const serialized = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
      expect(serialized).toContain('10\\. **1257-ССР-1**');
      expect(serialized).toContain('11\\. ++ВОС-1++');
      const viewed = render(<RichTextView markdown={serialized} density="chat" />);
      expect(viewed.container.querySelector('ol')).toBeNull();
      expect(viewed.container.querySelector('strong')?.textContent).toBe('ОТСЮДА');
      viewed.unmount();

      // Плашка позволяет 1 кликом переключить в «Оставить списком» и «Только текст».
      expect(offers).toHaveLength(1);
      expect(offers[0]!.kind).toBe('external-list');

      expect(applyPasteOfferAction(editor, offers[0]!, 'keep-list')).toBe(true);
      expect(editor.getHTML()).toContain('<ol start="10">');
      expect(editor.getHTML()).toContain('<strong>1257-ССР-1</strong>');

      // Ctrl+Z возвращает состояние обратно (без <ol>).
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getHTML()).not.toContain('<ol');

      // Переключение в «Только текст» снимает всё форматирование.
      expect(applyPasteOfferAction(editor, offers[0]!, 'plain')).toBe(true);
      expect(editor.getHTML()).not.toContain('<strong>');
      expect(editor.getText()).toContain('10. 1257-ССР-1');
    } finally {
      dispose();
    }
  });

  it('flattenExternalHtmlLists корректно разворачивает вложенные списки и не дублирует существующие номера', () => {
    const html = [
      '<ol start="5"><li>5. Уже с номером<ul><li><em>Вложенный</em></li></ul></li></ol>',
    ].join('');
    const flat = flattenExternalHtmlLists(html)!;
    expect(flat).not.toContain('<ol');
    expect(flat).not.toContain('<ul');
    expect(flat).toContain('5. Уже с номером');
    expect(flat).not.toContain('5. 5.');
    expect(flat).toContain('- <em>Вложенный</em>');
  });

  it('sanitizeExternalHtml чистит ложную жирность Google Docs и конвертирует inline-стили в strong/em/u/s', () => {
    const gdocsHtml =
      '<b style="font-weight: normal">Обычный <span style="font-weight: 700">жирный</span> ' +
      '<span style="font-style: italic; text-decoration: underline">курсив+подчёрк</span> ' +
      '<span style="text-decoration: line-through">зачёрк</span></b>';
    const clean = sanitizeExternalHtml(gdocsHtml)!;
    expect(clean).not.toContain('<b');
    expect(clean).toContain('Обычный ');
    expect(clean).toContain('<strong>жирный</strong>');
    expect(clean).toContain('<em><u data-rt-u="">курсив+подчёрк</u></em>');
    expect(clean).toContain('<s>зачёрк</s>');
  });

  it('сырой Markdown (text/plain без HTML): сметы 10./- не триггерят плашку, а **жирный**/++подчёрк++ предлагают применить', () => {
    expect(hasExplicitMarkdownFormatting('10. 1257-ССР-1\n11. ВОС-1\n- 150 мм\n+ 20')).toBe(false);
    expect(hasExplicitMarkdownFormatting('Обычный текст 2*3*4 и foo_bar_baz')).toBe(false);
    expect(
      hasExplicitMarkdownFormatting('**Важно**: ++проверить++ [документ](https://example.com)'),
    ).toBe(true);

    const { editor, cleanup: dispose } = mountEditor('chat');
    try {
      const preventDefault = vi.fn();
      const offers: PasteOffer[] = [];
      const md = '**Важно**: ++проверить++';
      const handled = handleSmartRichPaste(editor, { preventDefault }, md, '', {
        onOffer: (o) => offers.push(o),
      });
      expect(handled).toBe(true);
      expect(editor.getHTML()).not.toContain('<strong>');
      expect(editor.getText()).toContain('**Важно**');
      expect(offers).toHaveLength(1);
      expect(offers[0]!.kind).toBe('raw-markdown');

      expect(applyPasteOfferAction(editor, offers[0]!, 'apply-markdown')).toBe(true);
      expect(editor.getHTML()).toContain('<strong>Важно</strong>');
      expect(editor.getHTML()).toContain('<u data-rt-u="">проверить</u>');
    } finally {
      dispose();
    }
  });

  it('Ctrl+Shift+V (plainOnly) вставляет чистый текст без форматирования и без плашки', () => {
    const { editor, cleanup: dispose } = mountEditor('chat');
    try {
      const preventDefault = vi.fn();
      const onOffer = vi.fn();
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault },
        'Жирный текст',
        wrapNodusClipboardHtml('<strong>Жирный текст</strong>'),
        { plainOnly: true, onOffer },
      );
      expect(handled).toBe(true);
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(onOffer).not.toHaveBeenCalled();
      expect(editor.getHTML()).not.toContain('<strong>');
      expect(editor.getText()).toBe('Жирный текст');
    } finally {
      dispose();
    }
  });

  it('RichTextPasteBar рендерит кнопки по типу предложения и вызывает onApply / onDismiss', async () => {
    const onApply = vi.fn();
    const onDismiss = vi.fn();
    const offer: PasteOffer = {
      id: 1,
      kind: 'external-list',
      from: 1,
      to: 10,
      plain: '10. A',
      originalListHtml: '<ol start="10"><li>A</li></ol>',
    };
    const { rerender } = render(
      <RichTextPasteBar offer={offer} onApply={onApply} onDismiss={onDismiss} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: ui.richText.pasteKeepAsList }));
    expect(onApply).toHaveBeenCalledWith('keep-list');
    fireEvent.click(screen.getByRole('button', { name: ui.richText.pasteAsPlain }));
    expect(onApply).toHaveBeenCalledWith('plain');
    fireEvent.click(screen.getByRole('button', { name: ui.richText.pasteDismiss }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(
      <RichTextPasteBar
        offer={{ id: 2, kind: 'raw-markdown', from: 1, to: 10, plain: '**hi**' }}
        onApply={onApply}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: ui.richText.pasteApplyMarkdown }));
    expect(onApply).toHaveBeenCalledWith('apply-markdown');
  });

  it('внешний HTML без списков сохраняет инлайн-стили и предлагает «Только текст»', () => {
    const { editor, cleanup: dispose } = mountEditor('chat');
    try {
      const preventDefault = vi.fn();
      const offers: PasteOffer[] = [];
      const html = '<p><strong style="font-family: Times">Важно</strong> и <em>курсив</em></p>';
      const handled = handleSmartRichPaste(editor, { preventDefault }, 'Важно и курсив', html, {
        onOffer: (o) => offers.push(o),
      });
      expect(handled).toBe(true);
      expect(editor.getHTML()).toContain('<strong>Важно</strong>');
      expect(editor.getHTML()).toContain('<em>курсив</em>');
      expect(editor.getHTML()).not.toContain('Times');
      expect(offers).toHaveLength(1);
      expect(offers[0]!.kind).toBe('external-rich');

      expect(applyPasteOfferAction(editor, offers[0]!, 'plain')).toBe(true);
      expect(editor.getHTML()).not.toContain('<strong>');
      expect(editor.getText()).toBe('Важно и курсив');
    } finally {
      dispose();
    }
  });
});
