// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createRichTextExtensions,
  escapeRichTextMarkers,
  type PasteOffer,
} from './rich-text-extensions.js';
import { applyPasteOfferAction } from './rich-text-paste-actions.js';
import { sanitizeExternalHtml } from './rich-text-paste-normalize.js';
import { handleSmartRichPaste } from './rich-text-paste.js';
import { RichTextView } from './rich-text-view.js';

afterEach(() => {
  cleanup();
});

/** Детерминированный генератор псевдослучайных чисел `mulberry32` (воспроизводимый seed). */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Выбирает случайный элемент массива. */
function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

/** Словарь фрагментов для генерации кривого офисного/веб-HTML. */
const SAMPLE_PHRASES = [
  'автогидроподъемник',
  '10. 1257-ССР-1',
  '- 150 мм',
  '+ 20 кПа',
  '#404 шифр',
  '«Пассатпроект»',
  'кабель &amp; лотки',
  'смету (новую)',
  'проверка 2*3*4',
  'текст\u200Bс\uFEFFмусором\u00A0и пробелом',
  'инженер 👨‍💻 готов',
];

const WRAPPERS = [
  (inner: string) => `<span style="font-family:'Times New Roman';font-size:12pt">${inner}</span>`,
  (inner: string) => `<span lang="RU">${inner}</span>`,
  (inner: string) => `<span><span>${inner}</span></span>`,
  (inner: string) => `<b style="font-weight:normal">${inner}</b>`,
  (inner: string) => `<strong style="font-weight:400">${inner}</strong>`,
  (inner: string) => `<span style="font-weight:700">${inner}</span>`,
  (inner: string) => `<span style="font-style:italic">${inner}</span>`,
  (inner: string) => `<span style="text-decoration:underline">${inner}</span>`,
  (inner: string) => `<span style="text-decoration:line-through">${inner}</span>`,
  (inner: string) => `<a name="_Toc123">${inner}</a>`,
  (inner: string) => `<a href="javascript:alert(1)">${inner}</a>`,
  (inner: string) =>
    `<a href="https://example.com"><span style="text-decoration:underline">${inner}</span></a>`,
  (inner: string) => `<p class="MsoNormal">${inner}<o:p>&nbsp;</o:p></p>`,
  (inner: string) => `<div><font face="Arial">${inner}</font></div>`,
  (inner: string) => `<strike>${inner}</strike>`,
];

const OFFICE_NOISE = [
  '<head><style>a:link { text-decoration:underline; } h1 { font-weight:bold; }</style></head>',
  '<!--[if gte mso 9]><xml><w:WordDocument/></xml><![endif]-->',
  '<!--StartFragment-->',
  '<!--EndFragment-->',
  '<script>evil()</script>',
  '<img src="x" onerror="evil()">',
  '<o:p>&nbsp;</o:p>',
];

/** Генерирует один случайный враждебный/офисный HTML-документ из детерминированного seed. */
function buildFuzzedOfficeHtml(rng: () => number): { html: string; coreWords: string[] } {
  const count = 1 + Math.floor(rng() * 3);
  const parts: string[] = [];
  const coreWords: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const phrase = pick(rng, SAMPLE_PHRASES);
    // Берём «якорное» слово без спецсимволов, которое обязано выжить после очистки.
    const anchor = phrase
      .replace(/&amp;/g, '&')
      .replace(/[\u200B\uFEFF\u00A0]/g, ' ')
      .split(/\s+/)[0]!;
    if (anchor.length >= 3) coreWords.push(anchor);

    let chunk = phrase;
    const depth = 1 + Math.floor(rng() * 3);
    for (let d = 0; d < depth; d += 1) {
      chunk = pick(rng, WRAPPERS)(chunk);
    }
    parts.push(chunk);
  }

  const headNoise = rng() > 0.3 ? OFFICE_NOISE[0]! : '';
  const bodyNoise = rng() > 0.4 ? pick(rng, OFFICE_NOISE.slice(1)) : '';
  const html = `<html>${headNoise}<body><!--StartFragment-->${bodyNoise}${parts.join(' ')}<!--EndFragment--></body></html>`;
  return { html, coreWords };
}

/** Запрещённые утечки HTML/Office в итоговом тексте редактора и пузыря. */
const LEAK_RE =
  /<\/?(?:span|a|p|div|b|strong|em|u|s|o:p|script|img)\b|StartFragment|EndFragment|MsoNormal|javascript:|&nbsp;|[\uFEFF\u200B\u00AD\u00A0]/i;

describe('Детерминированный fuzz-тест вставки и round-trip Markdown (#2080)', () => {
  it('200 сгенерированных офисных/кривых HTML-вставок никогда не протекают тегами и переживают round-trip', () => {
    const rng = createSeededRandom(0x2080cafe);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
      contentType: 'markdown',
    });

    try {
      for (let i = 0; i < 200; i += 1) {
        editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
        const { html, coreWords } = buildFuzzedOfficeHtml(rng);

        // 1. Идемпотентность санитайзера на каждом fuzz-пейлоаде.
        const cleanOnce = sanitizeExternalHtml(html);
        if (cleanOnce !== null) {
          expect(sanitizeExternalHtml(cleanOnce), `seed iter ${i}: идемпотентность`).toBe(
            cleanOnce,
          );
          expect(cleanOnce, `seed iter ${i}: пустой <span>`).not.toMatch(/<span>/i);
          expect(cleanOnce, `seed iter ${i}: пустой <a>`).not.toMatch(/<a>/i);
        }

        // 2. Вставка через боевой конвейер не падает и не впечатывает сырые теги.
        const handled = handleSmartRichPaste(
          editor,
          { preventDefault: vi.fn() },
          coreWords.join(' '),
          html,
        );
        expect(handled).toBe(true);

        const text = editor.getText();
        const md = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
        expect(text, `seed iter ${i}: утечка в editor.getText(): ${text}`).not.toMatch(LEAK_RE);
        expect(md, `seed iter ${i}: утечка в editor.getMarkdown(): ${md}`).not.toMatch(LEAK_RE);
        for (const word of coreWords) {
          expect(text, `seed iter ${i}: потеряно слово ${word}`).toContain(word);
        }

        // 3. Проверка 1-го из каждых 5 кейсов через полный рендер `RichTextView` + повторную загрузку на правку.
        if (i % 5 === 0) {
          const viewed = render(<RichTextView markdown={md} density="chat" />);
          const viewedText = viewed.container.textContent ?? '';
          expect(viewedText, `seed iter ${i}: утечка в RichTextView`).not.toMatch(LEAK_RE);
          for (const word of coreWords) {
            expect(viewedText, `seed iter ${i}: потеряно слово в пузыре`).toContain(word);
          }
          viewed.unmount();

          editor.commands.setContent(md, { contentType: 'markdown', emitUpdate: false });
          expect(editor.getText(), `seed iter ${i}: утечка после повторной правки`).not.toMatch(
            LEAK_RE,
          );
          const md2 = escapeRichTextMarkers(editor.getMarkdown().trimEnd(), 'chat');
          expect(md2, `seed iter ${i}: утечка в md2`).not.toMatch(LEAK_RE);
        }
      }
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it('вставка списка после текста в непустом абзаце → «Оставить списком» сохраняет все пункты (1 и 2+) и start="10"', () => {
    for (const itemCount of [1, 2] as const) {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const editor = new Editor({
        element: host,
        extensions: createRichTextExtensions({ profile: 'chat' }),
        content: 'Привет ',
        contentType: 'markdown',
      });
      try {
        editor.commands.focus('end');
        const html =
          itemCount === 1
            ? '<ol start="10"><li><b>Первый</b></li></ol>'
            : '<ol start="10"><li><b>Первый</b></li><li><i>Второй</i></li></ol>';
        const plain = itemCount === 1 ? '10. Первый' : '10. Первый\n11. Второй';
        const offers: PasteOffer[] = [];
        handleSmartRichPaste(editor, { preventDefault: vi.fn() }, plain, html, {
          onOffer: (o) => offers.push(o),
        });
        expect(offers).toHaveLength(1);
        expect(applyPasteOfferAction(editor, offers[0]!, 'keep-list')).toBe(true);
        const dom = document.createElement('div');
        dom.innerHTML = editor.getHTML();
        const ol = dom.querySelector('ol[start="10"]');
        expect(ol, `ожидали <ol start="10"> для ${itemCount} п.`).not.toBeNull();
        expect(ol!.querySelectorAll('li')).toHaveLength(itemCount);
        expect(ol!.textContent).toContain('Первый');
        if (itemCount === 2) expect(ol!.textContent).toContain('Второй');
      } finally {
        editor.destroy();
        host.remove();
      }
    }
  });

  it('plainFallback не тянет CSS/JS из <style>/<script> в <body>, пустой <ul> не даёт плашку, а пустой Slice откатывается на plain', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: createRichTextExtensions({ profile: 'chat' }),
      content: '',
      contentType: 'markdown',
    });
    try {
      const offers: PasteOffer[] = [];
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '',
        '<body><style>body{color:red}</style><script>evil()</script><p><b>Только текст</b></p><p>Вторая строка</p></body>',
        { onOffer: (o) => offers.push(o) },
      );
      expect(offers).toHaveLength(1);
      expect(offers[0]!.plain).toBe('Только текст\nВторая строка');
      expect(offers[0]!.plain).not.toContain('color:red');
      expect(offers[0]!.plain).not.toContain('evil');

      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      const listOffers: PasteOffer[] = [];
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '',
        '<body><style>.x{color:blue}</style><ol start="5"><li>Пункт А</li><li>Пункт Б</li></ol></body>',
        { onOffer: (o) => listOffers.push(o) },
      );
      expect(listOffers).toHaveLength(1);
      expect(listOffers[0]!.kind).toBe('external-list');
      expect(listOffers[0]!.plain).toBe('5. Пункт А\n6. Пункт Б');
      expect(listOffers[0]!.plain).not.toContain('color:blue');

      // Пункты <ol>, начинающиеся с числа и пробела (`1257 ССР`, `150 мм`), сохраняют нумерацию,
      // а многоуровневый префикс `1.1. ` не дублируется.
      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '10. 1257 ССР\n11. 150 мм кабель',
        '<ol start="10"><li>1257 ССР</li><li>150 мм кабель</li></ol>',
      );
      expect(editor.getText()).toContain('10. 1257 ССР');
      expect(editor.getText()).toContain('11. 150 мм кабель');

      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        '1.1. Подпункт',
        '<ol><li>1.1. Подпункт</li></ol>',
      );
      expect(editor.getText()).toContain('1.1. Подпункт');
      expect(editor.getText()).not.toContain('1. 1.1.');

      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      const emptyListOffers: PasteOffer[] = [];
      handleSmartRichPaste(
        editor,
        { preventDefault: vi.fn() },
        'Текст рядом',
        '<ul><li></li></ul><p>Текст рядом</p>',
        { onOffer: (o) => emptyListOffers.push(o) },
      );
      expect(emptyListOffers).toHaveLength(0);
      expect(editor.getText()).toContain('Текст рядом');

      editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
      handleSmartRichPaste(editor, { preventDefault: vi.fn() }, '---', '<hr>');
      expect(editor.getText()).toBe('---');
    } finally {
      editor.destroy();
      host.remove();
    }
  });
});
