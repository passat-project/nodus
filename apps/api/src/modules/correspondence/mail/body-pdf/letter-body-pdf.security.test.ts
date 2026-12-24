import { defaultTreeAdapter, parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { describe, expect, it } from 'vitest';

import { sanitizeCss } from './letter-body-pdf.css.js';
import {
  MailHtmlTooComplexError,
  printHtml,
  sanitizeMailHtmlForPdf,
} from './letter-body-pdf.html.js';

/** Находит узел `<head>` в разобранном AST `parse5`. */
function findHead(
  doc: DefaultTreeAdapterTypes.Document,
): DefaultTreeAdapterTypes.Element | undefined {
  const htmlEl = doc.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      defaultTreeAdapter.isElementNode(node) && node.tagName.toLowerCase() === 'html',
  );
  return htmlEl?.childNodes.find(
    (node): node is DefaultTreeAdapterTypes.Element =>
      defaultTreeAdapter.isElementNode(node) && node.tagName.toLowerCase() === 'head',
  );
}

describe('letter-body-pdf security hardening (Волна 9: CSS, srcset, URL-разделение, AFE DoS, xmp/plaintext)', () => {
  it('fail-closed санитизирует <style> и style="...": блокирует @import, @font-face, @page, url(), escapes и SVG data-URI', () => {
    // 1. @import и @page удаляются полностью вместе с пустым тегом <style>.
    const withImport = sanitizeMailHtmlForPdf(
      '<style>@import url("file:///tmp/x");</style><p>Письмо</p>',
    );
    expect(withImport).not.toContain('<style');
    expect(withImport).not.toContain('@import');
    expect(withImport).not.toContain('file:///tmp');
    expect(withImport).toContain('<p>Письмо</p>');

    const withPage = sanitizeMailHtmlForPdf(
      '<style>@page{size:500cm 500cm;margin:0}</style><p>Ок</p>',
    );
    expect(withPage).not.toContain('<style');
    expect(withPage).not.toContain('@page');
    expect(withPage).toContain('<p>Ок</p>');

    // 2. @font-face и background-image:url(...) вырезаются, безопасные правила сохраняются.
    const mixedBlock = sanitizeMailHtmlForPdf(
      [
        '<style>',
        '@font-face{font-family:Leak;src:url("file:///tmp/secret.ttf")}',
        'body{color:#111;background-image:url("file:///tmp/x");font-size:14px}',
        'div{filter:url(#f);-webkit-filter:blur(1px);backdrop-filter:blur(2px);behavior:url(x.htc);-moz-binding:url(x.xml);background:-webkit-image-set(url("file:///tmp/y") 1x)}',
        '</style><p>Текст</p>',
      ].join(''),
    );
    expect(mixedBlock).toContain('color:#111');
    expect(mixedBlock).toContain('font-size:14px');
    expect(mixedBlock).not.toContain('@font-face');
    expect(mixedBlock).not.toContain('url(');
    expect(mixedBlock).not.toContain('file:///tmp');
    expect(mixedBlock).not.toContain('filter');
    expect(mixedBlock).not.toContain('behavior');
    expect(mixedBlock).not.toContain('-moz-binding');
    expect(mixedBlock).not.toContain('image-set');

    // 3. Обходы через CSS backslash escapes, line continuation и комментарии.
    const escapeVectors = [
      'body{background:\\75 rl("file:///tmp/x")}',
      '@\\69 mport "file:///tmp/x";',
      'body{background:u\\r\\l("file:///tmp/x")}',
      'body{background:u\\\r\nrl("file:///tmp/x")}',
      'body{background:\\5c 75rl("file:///tmp/x")}',
      'body{background:/*x*/url("file:///tmp/x")}',
      'body{background:u/*x*/rl("file:///tmp/x")}',
      'body{background:url("data:image/svg+xml;base64,PHN2Zz4=")}',
    ];
    for (const css of escapeVectors) {
      const cleanedBlock = sanitizeCss(css, 'block');
      expect(cleanedBlock.toLowerCase(), `утечка на block: ${css}`).not.toContain('file:');
      expect(cleanedBlock.toLowerCase(), `утечка url на block: ${css}`).not.toContain('url(');
      expect(cleanedBlock.toLowerCase(), `утечка @import на block: ${css}`).not.toContain(
        '@import',
      );
      expect(cleanedBlock.toLowerCase(), `утечка svg на block: ${css}`).not.toContain('svg+xml');
    }

    // 4. mXSS через декодирование \3c /style\3e сбрасывается fail-closed (как с file:, так и без него).
    for (const breakoutPayload of [
      '<style>body{content:"\\3c /style\\3e <iframe src=file:///tmp/>"}</style><p>Safe</p>',
      '<style>body{content:"\\3c /style\\3e <script>alert(1)</script>"}</style><p>Safe</p>',
    ]) {
      const styleBreakout = sanitizeMailHtmlForPdf(breakoutPayload);
      expect(styleBreakout).not.toContain('<iframe');
      expect(styleBreakout).not.toContain('<script');
      expect(styleBreakout).not.toContain('<style');
      expect(styleBreakout).toContain('<p>Safe</p>');
    }

    // 5. Inline style="...": деловое оформление сохраняется, опасные декларации и SVG data-URI режутся.
    const inlineSafe = sanitizeMailHtmlForPdf(
      '<p style="color:#333;font-weight:bold;padding:4px">Деловое письмо</p>',
    );
    expect(inlineSafe).toContain('style="color:#333;font-weight:bold;padding:4px"');

    const inlineMixed = sanitizeMailHtmlForPdf(
      '<p style="color:#333;background-image:\\75 rl(\'file:///tmp/x\');font-weight:bold">Текст</p>',
    );
    expect(inlineMixed).toContain('color:#333');
    expect(inlineMixed).toContain('font-weight:bold');
    expect(inlineMixed).not.toContain('file:///tmp');
    expect(inlineMixed).not.toContain('background-image');

    const inlineOnlyDangerous = sanitizeMailHtmlForPdf(
      '<div style="background:url(data:image/svg+xml,<svg onload=1>)">Блок</div>',
    );
    expect(inlineOnlyDangerous).not.toContain('style=');
    expect(inlineOnlyDangerous).not.toContain('svg+xml');
    expect(inlineOnlyDangerous).toContain('<div>Блок</div>');
  });

  it('полностью вырезает srcset и imagesrcset (вкл. обходы с не-ASCII пробелами &#160;)', () => {
    const html = [
      '<img src="img-0.png" srcset="a&#160;/../../secret.png 1x, img-0.png 2x" imagesrcset="img-0.png 1x" alt="Фото">',
      '<source srcset="file:///tmp/secret.png 1x">',
    ].join('');
    const sanitized = sanitizeMailHtmlForPdf(html);
    expect(sanitized).toContain('<img src="img-0.png" alt="Фото">');
    expect(sanitized).not.toContain('srcset');
    expect(sanitized).not.toContain('imagesrcset');
    expect(sanitized).not.toContain('secret.png');
  });

  it('разделяет URL-атрибуты: http/https режутся из ресурсных (src/poster/background/data), но сохраняются в href', () => {
    const emptyPixel =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const html = [
      '<img src="https://tracker.evil/pixel.png" alt="Трекер">',
      '<img src="http://nodus_api:3001/api/v1/health" alt="SSRF">',
      '<img src="img-0.svg" alt="SVG">',
      '<img src="img-1.webp" alt="Локальная">',
      `<img src="${emptyPixel}" alt="Заглушка">`,
      '<video poster="https://evil.example/poster.jpg"></video>',
      '<table><tr><td background="https://evil.example/bg.png">Ячейка</td></tr></table>',
      '<div data="https://evil.example/data.bin">Блок</div>',
      '<a href="https://example.com/doc">Ссылка</a>',
      '<a href="/etc/passwd">Локальный путь</a>',
      '<a href="../secret.txt">Traversal</a>',
      '<a href="\\\\server\\share">UNC</a>',
    ].join('');
    const sanitized = sanitizeMailHtmlForPdf(html);

    expect(sanitized).not.toContain('tracker.evil');
    expect(sanitized).not.toContain('nodus_api');
    expect(sanitized).not.toContain('img-0.svg');
    expect(sanitized).not.toContain('evil.example');
    expect(sanitized).not.toContain('/etc/passwd');
    expect(sanitized).not.toContain('../secret.txt');
    expect(sanitized).not.toContain('\\\\server');

    expect(sanitized).toContain('<img src="img-1.webp" alt="Локальная">');
    expect(sanitized).toContain(`src="${emptyPixel}"`);
    expect(sanitized).toContain('<a href="https://example.com/doc">Ссылка</a>');
  });

  // Тест гоняет 7 тяжёлых HTML-бомб подряд: локальные бюджеты DoS (< 2 с / < 1.5 с)
  // проверяются внутри, а суммарно под v8 coverage нужно больше дефолтных 5 с.
  it('защищает от O(N²) Active Formatting Elements cloning DoS (ограничение длины атрибутов и лимиты AST)', () => {
    // 1. Средняя AFE-бомба с длинным href (> 4096): атрибут удаляется, сериализация компактна.
    const longHrefBomb = `<p><a href="https://x.com/${'a'.repeat(8_000)}">1</p>${'<p>2</p>'.repeat(500)}`;
    const cleanedLongHref = sanitizeMailHtmlForPdf(longHrefBomb);
    expect(cleanedLongHref).not.toContain('https://x.com/');
    expect(cleanedLongHref.length).toBeLessThan(30_000);

    // 2. Умеренная AFE-бомба с допустимым href (1000 симв.) × 500 укладывается в бюджет (≈ 515 КБ).
    const moderateAfe = `<p><a href="https://x.com/${'a'.repeat(1_000)}">1</p>${'<p>2</p>'.repeat(500)}`;
    const cleanedModerate = sanitizeMailHtmlForPdf(moderateAfe);
    expect(cleanedModerate.length).toBeGreaterThan(500_000);
    expect(cleanedModerate.length).toBeLessThan(1_000_000);

    // 3. Большая AFE-бомба (~20 МБ оценённого AST при ~37 КБ входа) мгновенно режется MailHtmlTooComplexError ДО serialize().
    const payload1k = 'a'.repeat(1_000);
    const hugeAfeBytesBomb = [
      `<p><a href="https://x.com/${payload1k}"><b title="${payload1k}"><i title="${payload1k}"><u title="${payload1k}"><s title="${payload1k}">1</p>`,
      '<p>2</p>'.repeat(4_000),
    ].join('');
    expect(() => sanitizeMailHtmlForPdf(hugeAfeBytesBomb)).toThrow(MailHtmlTooComplexError);
    expect(() => printHtml(hugeAfeBytesBomb)).toThrow(MailHtmlTooComplexError);

    // 4. Превышение лимита узлов AST (> 150 000 узлов при AFE-реконструкции 10 тегов × 15 000 абзацев) бросает MailHtmlTooComplexError.
    const hugeNodesBomb = `<p><a><b><i><u><s><big><small><em><strong><code>1</p>${'<p>2</p>'.repeat(15_000)}`;
    expect(() => sanitizeMailHtmlForPdf(hugeNodesBomb)).toThrow(MailHtmlTooComplexError);

    // 4б. Noah's Ark AFE-бомба с различающимися атрибутами (~11 КБ входа → 301К узлов в parse5):
    // ограниченный `treeAdapter` прерывает парсинг прямо внутри `parse()` без OOM-материализации дерева!
    const distinctAttrs = Array.from({ length: 300 }, (_, i) => `<b id="${i}">`).join('');
    const noahArkBomb = `<p>${distinctAttrs}1</p>${'<p>x</p>'.repeat(1_000)}`;
    expect(noahArkBomb.length).toBeLessThan(15_000);
    const t0 = performance.now();
    expect(() => sanitizeMailHtmlForPdf(noahArkBomb)).toThrow(MailHtmlTooComplexError);
    expect(performance.now() - t0).toBeLessThan(2_000);

    // 4в. CSS `-webkit-backdrop-filter` и одиночный хвостовой `\` fail-closed сбрасываются.
    expect(sanitizeCss('div{-webkit-backdrop-filter:blur(20px);color:red}', 'block')).toBe(
      'div{color:red}',
    );
    expect(sanitizeCss('color:red\\', 'inline')).toBe('');

    // 4г. Foster-parenting внутри `<table>` (100К `<br>` + 20К пар `'a '`) работает за O(N+M), а не O(N×M).
    const fosterBomb = `<table>${'<br>'.repeat(100_000)}${'a '.repeat(20_000)}`;
    const tFoster = performance.now();
    const cleanedFoster = sanitizeMailHtmlForPdf(fosterBomb);
    expect(performance.now() - tFoster).toBeLessThan(1_500);
    expect(cleanedFoster).toContain('<table>');

    // 5. Большая inline data:image/png картинка (> 4096 симв., но ≤ 10 МБ) на <img> сохраняется!
    const largeInlinePng = `data:image/png;base64,${'A'.repeat(10_000)}`;
    const withLargeImg = sanitizeMailHtmlForPdf(`<img src="${largeInlinePng}" alt="Большая">`);
    expect(withLargeImg).toContain(largeInlinePng);
  }, 15_000);

  it('вырезает <xmp> и <plaintext>, а печатный <style> вставляет последним в <head> с background-image:none!important', () => {
    const withRawLegacy = sanitizeMailHtmlForPdf(
      '<p>До</p><xmp><iframe src="file:///tmp/"></iframe></xmp><p>Между</p><plaintext><script>alert(1)</script>',
    );
    expect(withRawLegacy).toContain('<p>До</p>');
    expect(withRawLegacy).toContain('<p>Между</p>');
    expect(withRawLegacy).not.toContain('<xmp');
    expect(withRawLegacy).not.toContain('<plaintext');
    expect(withRawLegacy).not.toContain('<iframe');
    expect(withRawLegacy).not.toContain('<script');

    // Печатный <style> стоит строго ПОСЛЕДНИМ ребёнком <head> (после стилей самого письма).
    const printed = printHtml(
      '<html><head><title>Договор</title><style>body{background:#000;color:#fff}</style></head><body><p>Текст</p></body></html>',
    );
    const parsed = parse(printed, { scriptingEnabled: false });
    const head = findHead(parsed);
    expect(head).toBeDefined();
    const lastChild = head!.childNodes[head!.childNodes.length - 1];
    expect(lastChild && defaultTreeAdapter.isElementNode(lastChild)).toBe(true);
    const lastStyle = lastChild as DefaultTreeAdapterTypes.Element;
    expect(lastStyle.tagName.toLowerCase()).toBe('style');
    const styleText = lastStyle.childNodes
      .filter((n) => defaultTreeAdapter.isTextNode(n))
      .map((n) => n.value)
      .join('');
    expect(styleText).toContain('background:#fff!important');
    expect(styleText).toContain('background-image:none!important');
  });
});
