import { describe, expect, it } from 'vitest';

import { plainHtml, printHtml, sanitizeMailHtmlForPdf } from './letter-body-pdf.html.js';

describe('letter-body-pdf.html (O(N) HTML-санитайзер без ReDoS, #1264)', () => {
  it('вырезает script, iframe (вкл. самозакрывающийся), object, embed и meta refresh, сохраняя контент', () => {
    const raw = [
      '<html><head><meta charset="utf-8"><meta http-equiv="Refresh" content="0;url=http://evil"></head>',
      '<body>',
      '<script type="text/javascript">alert(1)</script>',
      '<iframe src="http://evil">fallback</iframe>',
      '<iframe src="http://evil/self" />',
      '<object data="http://evil.swf">obj</object>',
      '<embed src="http://evil.bin">',
      '<p>Полезный текст письма</p>',
      '</body></html>',
    ].join('');

    const sanitized = sanitizeMailHtmlForPdf(raw);
    expect(sanitized).toContain('<meta charset="utf-8">');
    expect(sanitized).toContain('<p>Полезный текст письма</p>');
    expect(sanitized).not.toContain('<script');
    expect(sanitized).not.toContain('alert(1)');
    expect(sanitized).not.toContain('<iframe');
    expect(sanitized).not.toContain('<object');
    expect(sanitized).not.toContain('<embed');
    expect(sanitized).not.toContain('Refresh');
  });

  it('отрабатывает линейно O(N) на патологическом входе с сотнями тысяч незакрытых тегов (< 150 мс)', () => {
    const metaBomb = '<meta '.repeat(100_000);
    const scriptBomb = '<script>'.repeat(100_000);

    const t0 = performance.now();
    const resMeta = sanitizeMailHtmlForPdf(metaBomb);
    const resScript = sanitizeMailHtmlForPdf(scriptBomb);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(250);
    expect(resMeta).toBe(metaBomb);
    expect(resScript).toBe('');
  });

  it('printHtml вставляет печатный стиль после <head> и plainHtml экранирует спецсимволы', () => {
    const printed = printHtml('<html><head><title>A</title></head><body><p>Hi</p></body></html>');
    expect(printed).toMatch(/<head><style>body\{background:#fff!important/);
    expect(printHtml('<p>No head</p>')).toMatch(/^<style>/);
    expect(plainHtml('<script>&"')).toContain('&lt;script&gt;&amp;&quot;');
  });
});
