// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  copyPayloadFromMessage,
  sanitizeClipboardHtml,
  wrapWithInlineAncestors,
  writeClipboardPayload,
} from './message-clipboard.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('message-clipboard (#1699)', () => {
  it('sanitizeClipboardHtml сохраняет безопасное форматирование и удаляет опасные теги/атрибуты', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<p class="my-0" style="color:red"><strong>Жирный</strong> и ',
      '<span data-rt-color="red" class="rt-color-red">красный</span> и ',
      '<mark data-rt-bg="yellow">маркер</mark> и ',
      '<u data-rt-u="">подчёркнутый</u></p>',
      '<a href="https://example.com" onclick="alert(1)">ссылка</a>',
      '<a href="javascript:alert(1)">плохая</a>',
      '<script>evil()</script><img src="x" onerror="evil()" /><svg><path /></svg>',
    ].join('');

    const html = sanitizeClipboardHtml(host)!;
    expect(html).toContain('<strong>Жирный</strong>');
    expect(html).toContain('<span data-rt-color="red">красный</span>');
    expect(html).toContain('<mark data-rt-bg="yellow">маркер</mark>');
    expect(html).toContain('<u data-rt-u="">подчёркнутый</u>');
    expect(html).toContain('<a href="https://example.com">ссылка</a>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('class=');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg');
  });

  it('wrapWithInlineAncestors сохраняет жирный и цвет при выделении внутри тега', () => {
    const host = document.createElement('span');
    host.innerHTML = '<span data-rt-color="red"><strong>привет мир</strong></span>';
    const strong = host.querySelector('strong')!;
    const range = document.createRange();
    range.setStart(strong.firstChild!, 0);
    range.setEnd(strong.firstChild!, 6);

    const wrapped = wrapWithInlineAncestors(
      range.cloneContents(),
      range.commonAncestorContainer,
      host,
    );
    expect(sanitizeClipboardHtml(wrapped)).toBe(
      '<span data-rt-color="red"><strong>привет</strong></span>',
    );
  });

  it('copyPayloadFromMessage берёт чистый текст и HTML из DOM при markdown, а без DOM — stripRichTextKeepLines', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<span data-slot="message-text"><p><strong>Важно</strong>: - 150 мм</p></span>';

    const fromDom = copyPayloadFromMessage(container, {
      text: '**Важно**: \\- 150 мм',
      textFormat: 'markdown',
    });
    expect(fromDom.plain).toBe('Важно: - 150 мм');
    expect(fromDom.html).toBe('<p><strong>Важно</strong>: - 150 мм</p>');

    const fromPlainDom = copyPayloadFromMessage(container, {
      text: '2*3*4',
      textFormat: 'plain',
    });
    expect(fromPlainDom.html).toBeNull();

    const fallback = copyPayloadFromMessage(null, {
      text: '**Важно**\n\\- 150 мм\n2\\*3',
      textFormat: 'markdown',
    });
    expect(fallback).toEqual({ plain: 'Важно\n- 150 мм\n2*3', html: null });
  });

  it('writeClipboardPayload пишет ClipboardItem с text/plain + text/html и откатывается на writeText', async () => {
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write, writeText },
    });

    await writeClipboardPayload({ plain: 'Важно', html: '<strong>Важно</strong>' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(writeText).not.toHaveBeenCalled();

    // При отказе navigator.clipboard.write должен сработать откат на writeText.
    write.mockRejectedValueOnce(new Error('not allowed'));
    await writeClipboardPayload({ plain: 'Важно', html: '<strong>Важно</strong>' });
    expect(writeText).toHaveBeenCalledWith('Важно');
  });
});
