// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLIPBOARD_FIXTURES, type ClipboardFixture } from './__fixtures__/clipboard-fixtures.js';
import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  type PasteOffer,
} from './rich-text-extensions.js';
import { plainTextToPasteContent } from './rich-text-list-commands.js';
import { applyPasteOfferAction } from './rich-text-paste-actions.js';
import { sanitizeExternalHtml } from './rich-text-paste-normalize.js';
import { insertParsedHtml } from './rich-text-paste-slice.js';
import { handleSmartRichPaste } from './rich-text-paste.js';
import { RichTextView } from './rich-text-view.js';

afterEach(() => {
  cleanup();
});

/** Запрещённые артефакты сырого HTML и Microsoft Office, которые НИКОГДА не должны всплывать в тексте. */
const FORBIDDEN_RAW_ARTIFACTS = [
  '<span',
  '</span>',
  '<a ',
  '<a>',
  '</a>',
  '<p>',
  '</p>',
  '<div',
  '</div>',
  '<o:p',
  'MsoNormal',
  'MsoListParagraph',
  'StartFragment',
  'EndFragment',
  'javascript:',
  'onerror=',
  '<script',
  '&nbsp;',
];

/** Невидимые мусорные символы Office/Google Docs, запрещённые в вставленном тексте. */
const FORBIDDEN_INVISIBLE_RE = /[\uFEFF\u200B\u00AD\u00A0]/u;

/** Монтирует боевой экземпляр Tiptap с тем же `contentType: 'markdown'`, что в `RichChatField`/`RichTextEditorImpl`. */
function mountProductionEditor(profile: 'chat' | 'document', initialMarkdown = '') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    extensions: createRichTextExtensions({ profile }),
    content: escapeRichTextMarkers(initialMarkdown, profile),
    contentType: 'markdown',
  });
  return {
    editor,
    cleanup: () => {
      editor.destroy();
      host.remove();
    },
  };
}

/** Выполняет вставку фикстуры так же, как живой редактор (перехват умной вставкой или штатный `parseSlice`/plain). */
function runFixturePaste(
  editor: Editor,
  fixture: ClipboardFixture,
): {
  handled: boolean;
  offers: PasteOffer[];
} {
  const offers: PasteOffer[] = [];
  const preventDefault = vi.fn();
  const handled = handleSmartRichPaste(editor, { preventDefault }, fixture.plain, fixture.html, {
    onOffer: (offer) => offers.push(offer),
  });
  if (!handled) {
    // Эмулируем штатный ProseMirror paste: родной HTML через `parseSlice`, чистый текст — через текст.
    if (fixture.html) {
      insertParsedHtml(editor, fixture.html);
    } else if (fixture.plain) {
      editor.chain().focus().insertContent(plainTextToPasteContent(fixture.plain)).run();
    }
  }
  return { handled, offers };
}

/** Проверяет отсутствие запрещённых HTML/Office артефактов и невидимого мусора в строке. */
function assertNoForbiddenArtifacts(value: string, label: string): void {
  const lower = value.toLowerCase();
  for (const artifact of FORBIDDEN_RAW_ARTIFACTS) {
    expect(lower, `${label} не должен содержать «${artifact}»`).not.toContain(
      artifact.toLowerCase(),
    );
  }
  expect(value, `${label} не должен содержать BOM/ZWSP/NBSP`).not.toMatch(FORBIDDEN_INVISIBLE_RE);
}

describe('Сквозные инварианты «Музея реальных буферов обмена» (#2080)', () => {
  for (const profile of ['chat', 'document'] as const) {
    describe(`профиль редактора: ${profile}`, () => {
      for (const fixture of CLIPBOARD_FIXTURES) {
        it(`${fixture.id}: ${fixture.source}`, () => {
          const { editor, cleanup: dispose } = mountProductionEditor(profile);
          try {
            const { handled, offers } = runFixturePaste(editor, fixture);

            expect(handled).toBe(fixture.expectIntercepted);
            expect(offers[0]?.kind ?? null).toBe(fixture.expectedOfferKind);

            const editorText = editor.getText();
            const editorHtml = editor.getHTML();
            const serializedMd = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), profile);

            // 1. В редакторе и сериализованном Markdown нет сырых тегов и невидимого мусора.
            assertNoForbiddenArtifacts(editorText, `${fixture.id} editor.getText()`);
            assertNoForbiddenArtifacts(serializedMd, `${fixture.id} editor.getMarkdown()`);

            // 2. Ключевые фразы пользователя сохранились без потерь.
            for (const expectedPiece of fixture.mustContainText) {
              expect(editorText).toContain(expectedPiece);
            }

            // 3. Заявленное смысловое форматирование выжило, запрещённое — не появилось.
            const domCheck = document.createElement('div');
            domCheck.innerHTML = editorHtml;
            for (const selector of fixture.mustHaveSelectors ?? []) {
              expect(
                domCheck.querySelector(selector),
                `${fixture.id}: ожидали селектор ${selector} в ${editorHtml}`,
              ).not.toBeNull();
            }
            for (const selector of fixture.mustNotHaveSelectors ?? []) {
              expect(
                domCheck.querySelector(selector),
                `${fixture.id}: не должно быть ${selector} в ${editorHtml}`,
              ).toBeNull();
            }

            // 4. Отображение отправленного сообщения в `RichTextView`: WYSIWYG-согласованность.
            const viewed = render(
              <RichTextView
                markdown={serializedMd}
                density={profile === 'chat' ? 'chat' : 'card'}
              />,
            );
            const viewedText = viewed.container.textContent ?? '';
            assertNoForbiddenArtifacts(viewedText, `${fixture.id} RichTextView.textContent`);
            for (const expectedPiece of fixture.mustContainText) {
              expect(viewedText).toContain(expectedPiece);
            }

            // 5. Полный round-trip «скопировал из пузыря → вставил обратно → открыл на правку».
            const viewRoot = viewed.container.firstElementChild as HTMLElement;
            const range = document.createRange();
            range.selectNodeContents(viewRoot);
            const sel = window.getSelection()!;
            sel.removeAllRanges();
            sel.addRange(range);
            const copied = new Map<string, string>();
            fireEvent.copy(viewRoot, {
              clipboardData: {
                setData: (type: string, data: string) => copied.set(type, data),
              },
            });
            viewed.unmount();

            // Открытие сообщения на повторное редактирование (`setContent(..., { contentType: 'markdown' })`).
            editor.commands.setContent(escapeRichTextMarkers(serializedMd, profile), {
              contentType: 'markdown',
              emitUpdate: false,
            });
            const reEditedMd = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), profile);
            assertNoForbiddenArtifacts(editor.getText(), `${fixture.id} after re-edit getText()`);
            assertNoForbiddenArtifacts(reEditedMd, `${fixture.id} after re-edit getMarkdown()`);
            for (const expectedPiece of fixture.mustContainText) {
              expect(editor.getText()).toContain(expectedPiece);
            }

            // Повторная вставка скопированного из пузыря HTML в чистый редактор не порождает тегов.
            const copiedHtml = copied.get('text/html') ?? '';
            const copiedPlain = copied.get('text/plain') ?? '';
            if (copiedHtml) {
              const second = mountProductionEditor(profile);
              try {
                const secondHandled = handleSmartRichPaste(
                  second.editor,
                  { preventDefault: vi.fn() },
                  copiedPlain,
                  copiedHtml,
                );
                expect(secondHandled).toBe(false);
                insertParsedHtml(second.editor, copiedHtml);
                assertNoForbiddenArtifacts(
                  second.editor.getText(),
                  `${fixture.id} re-paste from RichTextView`,
                );
                for (const expectedPiece of fixture.mustContainText) {
                  expect(second.editor.getText()).toContain(expectedPiece);
                }
              } finally {
                second.cleanup();
              }
            }
          } finally {
            dispose();
          }
        });
      }
    });
  }

  it('идемпотентность sanitizeExternalHtml: повторный прогон по очищенному HTML даёт идентичный результат', () => {
    for (const fixture of CLIPBOARD_FIXTURES) {
      if (!fixture.html) continue;
      const once = sanitizeExternalHtml(fixture.html);
      if (once === null) continue;
      const twice = sanitizeExternalHtml(once);
      expect(twice, `идемпотентность для ${fixture.id}`).toBe(once);
      expect(once, `${fixture.id}: нет пустых <span>`).not.toMatch(/<span>/i);
      expect(once, `${fixture.id}: нет пустых <a>`).not.toMatch(/<a>/i);
    }
  });

  it('вставка обычного Word-фрагмента в середину существующего абзаца не рвёт строку и не вставляет <span>', () => {
    const { editor, cleanup: dispose } = mountProductionEditor('chat', 'Справка ');
    try {
      editor.commands.focus('end');
      const wordFixture = CLIPBOARD_FIXTURES.find(
        (f) => f.id === 'word_desktop_inline_span_bug_2080',
      )!;
      const offers: PasteOffer[] = [];
      const handled = handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        wordFixture.plain,
        wordFixture.html,
        { onOffer: (o) => offers.push(o) },
      );
      expect(handled).toBe(true);
      expect(offers).toHaveLength(0);
      expect(editor.getHTML()).toBe(
        '<p>Справка о продолжительности работы автогидроподъемника применяемого при прокладке оптического кабеля в лотках по технологическим эстакадам на высоте</p>',
      );
      expect(editor.getMarkdown().trim()).toBe(
        'Справка о продолжительности работы автогидроподъемника применяемого при прокладке оптического кабеля в лотках по технологическим эстакадам на высоте',
      );
    } finally {
      dispose();
    }
  });

  it('плашка переключения режима: apply-markdown, keep-list, plain и откат по Ctrl+Z работают чисто', () => {
    const { editor, cleanup: dispose } = mountProductionEditor('chat');
    try {
      // 1. Сырой Markdown → «Применить форматирование» → Ctrl+Z возвращает исходный текст.
      const mdOffers: PasteOffer[] = [];
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '**Важно**: ++проверить++ ~~старое~~ и [акт](https://example.com/act)',
        '',
        { onOffer: (o) => mdOffers.push(o) },
      );
      expect(mdOffers).toHaveLength(1);
      expect(applyPasteOfferAction(editor, mdOffers[0]!, 'apply-markdown')).toBe(true);
      expect(editor.getHTML()).toContain('<strong>Важно</strong>');
      expect(editor.getHTML()).toContain('<u data-rt-u="">проверить</u>');
      expect(editor.getHTML()).toContain('<s>старое</s>');
      expect(editor.getHTML()).toContain('https://example.com/act');
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getHTML()).not.toContain('<strong>');

      // 2. Внешний список Word/ONLYOFFICE → «Оставить списком» → Ctrl+Z → «Только текст».
      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      const listFixture = CLIPBOARD_FIXTURES.find(
        (f) => f.id === 'word_web_onlyoffice_ol_start_zwsp',
      )!;
      const listOffers: PasteOffer[] = [];
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        listFixture.plain,
        listFixture.html,
        { onOffer: (o) => listOffers.push(o) },
      );
      expect(listOffers).toHaveLength(1);
      expect(applyPasteOfferAction(editor, listOffers[0]!, 'keep-list')).toBe(true);
      expect(editor.getHTML()).toContain('<ol start="10">');
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getHTML()).not.toContain('<ol');
      expect(applyPasteOfferAction(editor, listOffers[0]!, 'plain')).toBe(true);
      expect(editor.getHTML()).not.toContain('<strong>');
      expect(editor.getText()).toContain('10. 1257-ССР-1');
    } finally {
      dispose();
    }
  });
});
