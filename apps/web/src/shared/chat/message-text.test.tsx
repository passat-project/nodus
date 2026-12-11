// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { isSingleEmoji, InlineEntityText, MessageText } from './message-text.js';
import { httpUrlSegments } from './link-preview-card.js';
import { registerLinkPreview } from './link-previews.js';

/** Одиночный эмодзи (#130, канон Telegram single-emoji): крупный живой глиф. */

afterEach(cleanup);

function glyph(root: HTMLElement, emoji: string): Element | null {
  return (
    Array.from(root.querySelectorAll('img, span')).find(
      (el) => el.tagName === 'IMG' && el.getAttribute('alt') === emoji,
    ) ?? null
  );
}

describe('MessageText — одиночный эмодзи (#130)', () => {
  it('одиночный эмодзи с анимацией — крупный WebP-глиф', () => {
    const { container } = render(<MessageText text="🔥" />);
    const img = glyph(container, '🔥');
    expect(img).not.toBeNull();
    expect(img?.className).toContain('size-11');
  });

  it('одиночный эмодзи без анимации — крупный глиф шрифтом', () => {
    const { container } = render(<MessageText text="🧭" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('🧭');
    // Глиф — ВНУТРИ маркера текста (обёрнут data-slot, #132 рамка выделения).
    const span = container.querySelector('[data-slot="message-text"] span');
    expect(span?.className).toContain('text-4xl');
  });

  it('текст с эмодзи и пробелами — обычный текст', () => {
    const { container } = render(<MessageText text="привет 👋 друг" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('привет');
  });
});

describe('isSingleEmoji (#130)', () => {
  it('эмодзи/текст/ZWJ-цепочки', () => {
    expect(isSingleEmoji('🔥')).toBe(true);
    expect(isSingleEmoji(' 🔥 ')).toBe(true);
    expect(isSingleEmoji('👍👍')).toBe(false);
    expect(isSingleEmoji('огонь')).toBe(false);
    expect(isSingleEmoji('')).toBe(false);
    // ZWJ-последовательность (рукопожатие и т.п.) — один кластер.
    expect(isSingleEmoji('🧑‍🔬')).toBe(true);
  });
});

describe('Автолинк http(s)-ссылок (#212 ревизия: ссылка — гипертекст)', () => {
  it('httpUrlSegments: ссылка с хвостовой пунктуацией — пунктуация текстом', () => {
    expect(httpUrlSegments('см. https://example.com/a, далее')).toEqual([
      { kind: 'text', value: 'см. ' },
      { kind: 'url', url: 'https://example.com/a' },
      { kind: 'text', value: ', далее' },
    ]);
  });

  it('httpUrlSegments: без ссылок — один текстовый кусок; пустой текст — пустой', () => {
    expect(httpUrlSegments('просто текст')).toEqual([{ kind: 'text', value: 'просто текст' }]);
    expect(httpUrlSegments('')).toEqual([{ kind: 'text', value: '' }]);
  });

  it('httpUrlSegments: несколько ссылок подряд', () => {
    expect(httpUrlSegments('http://a.dev и https://b.dev/x?y=1')).toEqual([
      { kind: 'url', url: 'http://a.dev' },
      { kind: 'text', value: ' и ' },
      { kind: 'url', url: 'https://b.dev/x?y=1' },
    ]);
  });

  it('ссылка в тексте рендерится якорем (новая вкладка, noopener)', () => {
    const { container } = render(<MessageText text="чертёж https://example.com/draw.pdf смотри" />);
    const anchor = container.querySelector('a[href="https://example.com/draw.pdf"]');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(anchor?.textContent).toBe('https://example.com/draw.pdf');
  });

  it('упоминание и ссылка в одном тексте: чип + якорь рядом', () => {
    const { container } = render(
      <MessageText text="@[Борис](user:11111111-1111-4111-8111-111111111111) глянь https://a.dev" />,
    );
    expect(container.querySelector('button')?.textContent).toBe('Борис');
    expect(container.querySelector('a[href="https://a.dev"]')).not.toBeNull();
  });

  it('textFormat="plain" сохраняет инженерные символы буквально, а "markdown" рендерит разметку (#720)', () => {
    const { container: plainC } = render(
      <MessageText text="> 500 кПа **жирный**" textFormat="plain" />,
    );
    expect(plainC.querySelector('blockquote')).toBeNull();
    expect(plainC.querySelector('strong')).toBeNull();
    expect(plainC.textContent).toContain('> 500 кПа **жирный**');

    const { container: mdC } = render(
      <MessageText
        text="**Срочно** ++проверить++ {c:red}отметку{/c} @[Борис](user:11111111-1111-4111-8111-111111111111)"
        textFormat="markdown"
      />,
    );
    expect(mdC.querySelector('strong')?.textContent).toBe('Срочно');
    expect(mdC.querySelector('u[data-rt-u]')?.textContent).toBe('проверить');
    expect(mdC.querySelector('span[data-rt-color="red"]')?.textContent).toBe('отметку');
    expect(mdC.querySelector('button')?.textContent).toBe('Борис');
  });

  it('инлайн-ссылки на сущности в plain, markdown и InlineEntityText (#1412)', () => {
    registerLinkPreview('demo_task', ({ id }) => (
      <span data-testid={`demo-preview-${id}`}>Задача #{id.slice(0, 4)}</span>
    ));
    const taskId = '5577e3bb-8658-4265-8b3d-b198b32131db';
    const url = `https://nodus.by/projects?cards=demo_task:${taskId}`;

    const { container: plainC } = render(<MessageText text={`Важная! ${url} проверь`} />);
    expect(plainC.textContent).toBe('Важная! Задача #5577 проверь');
    expect(plainC.querySelector(`[data-testid="demo-preview-${taskId}"]`)).not.toBeNull();

    const { container: mdC } = render(
      <MessageText text={`Срочно ${url} и portal://demo_task/${taskId}`} textFormat="markdown" />,
    );
    expect(mdC.querySelectorAll(`[data-testid="demo-preview-${taskId}"]`).length).toBe(2);
    expect(mdC.textContent).not.toContain('https://nodus.by');

    const { container: feedC } = render(<InlineEntityText text={`Смотри ${url}, ок`} />);
    expect(feedC.textContent).toBe('Смотри Задача #5577, ок');

    // Смешанный стек карточек (?cards=unregistered:...,demo_task:...): сырой URL не дублируется.
    const mixedUrl = `https://nodus.by/projects?cards=project:11111111-1111-4111-8111-111111111111,demo_task:${taskId}`;
    const { container: mixedPlain } = render(<MessageText text={`Стек ${mixedUrl} готов`} />);
    expect(mixedPlain.textContent).toBe('Стек Задача #5577 готов');
    expect(mixedPlain.textContent).not.toContain('https://nodus.by');

    const { container: mixedFeed } = render(<InlineEntityText text={`Стек ${mixedUrl} готов`} />);
    expect(mixedFeed.textContent).toBe('Стек Задача #5577 готов');

    // Лимит уникальных разворачиваемых сущностей (защита от амплификации запросов).
    const manyUrls = Array.from({ length: 15 }, (_, idx) => {
      const hex = String(idx + 1).padStart(12, '0');
      return `https://nodus.by/projects?cards=demo_task:5577e3bb-8658-4265-8b3d-${hex}`;
    }).join(' ');

    const { container: cappedPlain } = render(<MessageText text={manyUrls} />);
    expect(cappedPlain.querySelectorAll('[data-testid^="demo-preview-"]').length).toBe(10);

    const { container: cappedMd } = render(<MessageText text={manyUrls} textFormat="markdown" />);
    expect(cappedMd.querySelectorAll('[data-testid^="demo-preview-"]').length).toBe(10);

    const { container: cappedFeed } = render(<InlineEntityText text={manyUrls} />);
    expect(cappedFeed.querySelectorAll('[data-testid^="demo-preview-"]').length).toBe(3);

    const { container: cappedPassive } = render(<InlineEntityText text={manyUrls} passive />);
    expect(cappedPassive.querySelectorAll('[data-testid^="demo-preview-"]').length).toBe(2);
  });
});
