import { defaultTreeAdapter, parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { describe, expect, it } from 'vitest';

import { plainHtml, printHtml, sanitizeMailHtmlForPdf } from './letter-body-pdf.html.js';

/** Запрещённые теги, которые не должны появляться даже после повторного парсинга результата Chromium. */
const FORBIDDEN_REPARSED_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'svg',
  'math',
  'portal',
  'template',
  'noframes',
  'noembed',
  'xmp',
  'plaintext',
]);

/**
 * Повторно разбирает санитизированный HTML через `parse5` (`scriptingEnabled: false`, как Chromium
 * в Gotenberg) и проверяет, что в итоговом AST нет запрещённых тегов, комментариев и `<meta http-equiv>`.
 */
function assertNoDangerousNodesAfterReparse(sanitized: string, sourcePayload: string): void {
  const reparsed = parse(sanitized, { scriptingEnabled: false });
  const stack: DefaultTreeAdapterTypes.ParentNode[] = [reparsed];
  while (stack.length > 0) {
    const parent = stack.pop()!;
    for (const child of parent.childNodes) {
      expect(
        defaultTreeAdapter.isCommentNode(child),
        `комментарий остался на: ${sourcePayload}`,
      ).toBe(false);
      if (defaultTreeAdapter.isElementNode(child)) {
        const tag = child.tagName.toLowerCase();
        expect(FORBIDDEN_REPARSED_TAGS.has(tag), `опасный тег <${tag}> на: ${sourcePayload}`).toBe(
          false,
        );
        if (tag === 'meta') {
          expect(
            child.attrs.some((a) => a.name.toLowerCase() === 'http-equiv'),
            `<meta http-equiv> остался на: ${sourcePayload}`,
          ).toBe(false);
        }
        expect(
          child.attrs.some((a) => a.name.toLowerCase().startsWith('on')),
          `on*-атрибут остался на: ${sourcePayload}`,
        ).toBe(false);
        expect(
          child.attrs.some((a) => a.value.toLowerCase().includes('file:///tmp')),
          `file:///tmp остался в атрибуте на: ${sourcePayload}`,
        ).toBe(false);
        stack.push(child);
      }
    }
  }
}

describe('letter-body-pdf.html (WHATWG HTML5-санитайзер на parse5, #1264)', () => {
  it('вырезает script, iframe (вкл. самозакрывающийся), object, embed и meta http-equiv, сохраняя контент', () => {
    const raw = [
      '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
      '<meta http-equiv="Refresh" content="0;url=http://evil"></head>',
      '<body>',
      '<script type="text/javascript">alert(1)</script>',
      '<iframe src="http://evil">fallback</iframe>',
      '<object data="http://evil.swf">obj</object>',
      '<embed src="http://evil.bin">',
      '<p>Полезный текст письма</p>',
      '</body></html>',
    ].join('');

    const sanitized = sanitizeMailHtmlForPdf(raw);
    expect(sanitized).toContain('<head><meta charset="utf-8">');
    expect(sanitized).not.toContain('viewport');
    expect(sanitized).toContain('<p>Полезный текст письма</p>');
    expect(sanitized).not.toContain('<script');
    expect(sanitized).not.toContain('alert(1)');
    expect(sanitized).not.toContain('<iframe');
    expect(sanitized).not.toContain('<object');
    expect(sanitized).not.toContain('<embed');
    expect(sanitized).not.toContain('Refresh');
    assertNoDangerousNodesAfterReparse(sanitized, raw);

    // По HTML5 `<iframe ... />` не самозакрывается (RAWTEXT) и вырезается fail-closed целиком.
    const selfClosingIframe = sanitizeMailHtmlForPdf('<p>До</p><iframe src="http://evil/self" />');
    expect(selfClosingIframe).toContain('<p>До</p>');
    expect(selfClosingIframe).not.toContain('<iframe');
    assertNoDangerousNodesAfterReparse(selfClosingIframe, '<iframe src="http://evil/self" />');
  });

  it('отрабатывает линейно O(N) на патологических и глубоко вложенных входах без ReDoS и stack overflow', () => {
    const metaBomb = '<meta '.repeat(100_000);
    const scriptBomb = '<script>'.repeat(100_000);
    const unclosedQuoteBomb = `${'<div '.repeat(100_000)}a=">`;
    const unclosedCommentBomb = '<!-- '.repeat(100_000);
    const deepNested = `${'<div>'.repeat(12_000)}<p>Глубокий текст</p>${'</div>'.repeat(12_000)}`;

    const t0 = performance.now();
    const resMeta = sanitizeMailHtmlForPdf(metaBomb);
    const resScript = sanitizeMailHtmlForPdf(scriptBomb);
    const resQuote = sanitizeMailHtmlForPdf(unclosedQuoteBomb);
    const resComment = sanitizeMailHtmlForPdf(unclosedCommentBomb);
    const resDeep = sanitizeMailHtmlForPdf(deepNested);
    const elapsedMs = performance.now() - t0;

    // На 400К+ патологических токенах под V8 coverage линейный `parse5` укладывается в секунды,
    // тогда как квадратичный ReDoS (O(N^2)) зависает на минуты.
    expect(elapsedMs).toBeLessThan(5_000);
    expect(resMeta).toBe('<html><head><meta charset="utf-8"></head><body></body></html>');
    expect(resScript).toBe('<html><head><meta charset="utf-8"></head><body></body></html>');
    expect(resQuote).toBe('<html><head><meta charset="utf-8"></head><body></body></html>');
    expect(resComment).toBe('<html><head><meta charset="utf-8"></head><body></body></html>');
    expect(resDeep).toContain('<p>Глубокий текст</p>');
    expect(sanitizeMailHtmlForPdf('')).toBe('');
  });

  it('printHtml вставляет <meta charset="utf-8"> первым и печатный стиль последним в <head> AST', () => {
    const printed = printHtml('<html><head><title>A</title></head><body><p>Hi</p></body></html>');
    expect(printed).toMatch(
      /^<html><head><meta charset="utf-8"><title>A<\/title><style>body\{background:#fff!important;background-image:none!important.*<\/style><\/head><body><p>Hi<\/p><\/body><\/html>$/,
    );
    expect(printHtml('<p>No head</p>')).toMatch(
      /^<html><head><meta charset="utf-8"><style>body\{background:#fff!important;background-image:none!important.*<\/style><\/head><body><p>No head<\/p><\/body><\/html>$/,
    );
    expect(plainHtml('<script>&"')).toContain('&lt;script&gt;&amp;&quot;');
  });

  it('корректно обрабатывает Unicode (İ U+0130), комментарии (Outlook conditional) и экранирует атрибуты', () => {
    const prefix = '\u0130'.repeat(25);
    expect(sanitizeMailHtmlForPdf(`${prefix}<script>alert(1)</script><p>hi</p>`)).toContain(
      `${prefix}<p>hi</p>`,
    );
    expect(
      sanitizeMailHtmlForPdf('<p>İstanbul</p><script>x</script><p>Important contract</p>'),
    ).toBe(
      '<html><head><meta charset="utf-8"></head><body><p>İstanbul</p><p>Important contract</p></body></html>',
    );

    const withHead =
      '<!-- İİİ --><head><title>x</title></head><body><meta http-equiv="refresh" content="0"><p>body</p></body>';
    const printed = printHtml(withHead);
    expect(printed).toContain('<head><meta charset="utf-8"><title>x</title><style>');
    expect(printed).toContain('</style></head><body><p>body</p></body>');
    expect(printed).not.toContain('refresh');

    const outlook =
      '<!--[if mso]><script>x</script><iframe src="http://x"></iframe><![endif]--><p>Тело письма</p>';
    expect(sanitizeMailHtmlForPdf(outlook)).toBe(
      '<html><head><meta charset="utf-8"></head><body><p>Тело письма</p></body></html>',
    );
    expect(sanitizeMailHtmlForPdf('<!--><script>alert(1)</script><p>После</p>')).toBe(
      '<html><head><meta charset="utf-8"></head><body><p>После</p></body></html>',
    );
    expect(sanitizeMailHtmlForPdf('<!-- комм --!><script>alert(1)</script><p>После</p>')).toBe(
      '<html><head><meta charset="utf-8"></head><body><p>После</p></body></html>',
    );
    expect(sanitizeMailHtmlForPdf('<p>До</p><!-- незакрытый <script>x</script>')).toBe(
      '<html><head><meta charset="utf-8"></head><body><p>До</p></body></html>',
    );

    const quotedAttr =
      '<div title="пример <script> внутри" data-info=\'и <iframe>\'><v:shape alt="<object>"></v:shape><p>Сохранено</p></div>';
    const sanitizedQuoted = sanitizeMailHtmlForPdf(quotedAttr);
    expect(sanitizedQuoted).toContain('<v:shape alt="&lt;object&gt;"></v:shape>');
    expect(sanitizedQuoted).toContain('<p>Сохранено</p>');
    assertNoDangerousNodesAfterReparse(sanitizedQuoted, quotedAttr);
  });

  it('вырезает все исходные <meta> (вкл. charset и http-equiv) и вставляет единый <meta charset="utf-8"> первым в <head>', () => {
    const raw = [
      '<head><meta charset="windows-1251"><meta name="author" content="Иванов">',
      '<meta http-equiv=refresh/><meta http-equiv=REFRESH/><meta http-equiv=refreshed/>',
      '<meta http-equiv="&#114;efresh" content="0;url=file:///tmp/">',
      '<meta http-equiv="Content-Security-Policy" content="default-src *"></head><p>Кириллица и ESC\x1b$B</p>',
    ].join('');
    const sanitized = sanitizeMailHtmlForPdf(raw);
    expect(sanitized).toMatch(/^<html><head><meta charset="utf-8"><\/head>/);
    expect(sanitized).not.toContain('windows-1251');
    expect(sanitized).not.toContain('author');
    expect(sanitized).not.toContain('\x1b');
    expect(sanitized).toContain('<p>Кириллица и ESC$B</p>');
    expect(sanitized.toLowerCase()).not.toContain('http-equiv');
    assertNoDangerousNodesAfterReparse(sanitized, raw);

    // Проверка очистки мета-кодировок и ESC-последовательностей с сохранением кириллицы.
    const isoMeta =
      '<html><head><meta charset="iso-2022-jp"><meta http-equiv="Content-Type" content="text/html; charset=koi8-r"></head><body><p>Привет\x1b(Bмир</p></body></html>';
    const cleanedIso = sanitizeMailHtmlForPdf(isoMeta);
    expect(cleanedIso).toMatch(/^<html><head><meta charset="utf-8"><\/head>/);
    expect(cleanedIso.toLowerCase()).not.toContain('iso-2022-jp');
    expect(cleanedIso.toLowerCase()).not.toContain('koi8-r');
    expect(cleanedIso).not.toContain('\x1b');
    expect(cleanedIso).toContain('<p>Привет(Bмир</p>');
    assertNoDangerousNodesAfterReparse(cleanedIso, isoMeta);
  });

  it('блокирует все векторы обхода HTML5-атрибутов, RAWTEXT/RCDATA, комментариев и Волны 8 (H1–H4)', () => {
    const attackPayloads: readonly string[] = [
      // Прежние векторы HTML5-атрибутов и RAWTEXT/RCDATA
      `<a href=http://x.example/it's><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script><meta http-equiv="refresh" content="0;url=file:///tmp/x">`,
      `<div '><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script>`,
      `<p a=1'><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script><p b=2'>`,
      `<p>a <b don't</p><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script>`,
      `<meta x=a' http-equiv="refresh" content="0;url=file:///tmp/x"><script>alert(1)</script>`,
      `<style><!--</style><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script>`,
      `<style><!--</style><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script><!--x-->`,
      `<textarea><!--</textarea><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script>`,
      `<title><!--</title><iframe src="file:///tmp/secret"></iframe><script>alert(1)</script>`,
      `<div x=a"b><meta http-equiv="refresh" content="0;url=data:text/html,<h1>Подмена</h1>"><p>Письмо</p>`,
      // Класс 1 (H1): рекомпозиция через вырезаемые комментарии и теги
      '<if<!--x-->rame src="file:///tmp/"></iframe><p>Тело</p>',
      '<if<script></script>rame src="file:///tmp/"></iframe><p>Тело</p>',
      '<me<!--x-->ta http-equiv="refresh" content="0;url=file:///tmp/"><p>Тело</p>',
      '<sc<!--x-->ript>alert(1)</script><p>Тело</p>',
      // Класс 2 (H2): <noscript> при scriptingEnabled: false (и mXSS-экранирование при serialize)
      '<noscript><iframe src="file:///tmp/"></iframe></noscript>',
      '<head><noscript><meta http-equiv="refresh" content="0;url=file:///tmp/"></noscript></head>',
      '<body><noscript>&lt;iframe src="file:///tmp/"&gt;&lt;/iframe&gt;</noscript></body>',
      // Класс 3 (H3): foreign content (SVG/MathML/CDATA) + RAWTEXT (<style/>, <noframes>)
      '<svg><title><iframe src="file:///tmp/"></iframe></title></svg>',
      '<svg><style><embed src="file:///tmp/"></style></svg>',
      `<svg><![CDATA[<a title="]]><p><iframe src='file:///tmp/'></iframe><b x="></svg>`,
      `<style/><a title="</style><iframe src='file:///tmp/'></iframe><b x=">`,
      `<noframes><a title="</noframes><iframe src='file:///tmp/'></iframe><b x=">`,
      '<math><mtext><iframe src="file:///tmp/"></iframe></mtext></math>',
      // Класс 4 (H4): не-HTML5 пробелы (\x0b), HTML-сущности, frameset/frame, base, link, template, portal
      '<a x=\x0b"><iframe src="file:///tmp/"></iframe>',
      `<a x=1\x0by="><iframe src='file:///tmp/'></iframe><b z=">`,
      `<style></style\x0b><a title="</style><iframe src='file:///tmp/'></iframe><b x=">`,
      '<meta http-equiv="&#114;efresh" content="0;url=file:///tmp/">',
      '<html><head></head><frameset><frame src="file:///tmp/"></frameset></html>',
      '<base href="file:///tmp/">',
      '<link rel="stylesheet" href="file:///tmp/secret.css">',
      '<template><iframe src="file:///tmp/"></iframe></template>',
      '<portal src="file:///tmp/"></portal>',
    ];

    for (const payload of attackPayloads) {
      const sanitized = sanitizeMailHtmlForPdf(payload);
      expect(sanitized.toLowerCase(), `утечка <iframe на: ${payload}`).not.toContain('<iframe');
      expect(sanitized.toLowerCase(), `утечка <script на: ${payload}`).not.toContain('<script');
      expect(sanitized.toLowerCase(), `утечка <frame на: ${payload}`).not.toContain('<frame');
      expect(sanitized.toLowerCase(), `утечка <base на: ${payload}`).not.toContain('<base');
      expect(
        sanitized.toLowerCase().replace('<meta charset="utf-8">', ''),
        `утечка лишнего <meta на: ${payload}`,
      ).not.toContain('<meta');
      assertNoDangerousNodesAfterReparse(sanitized, payload);
    }

    // При рекомпозиции и unquoted-атрибутах легитимное тело письма после атаки сохраняется.
    expect(sanitizeMailHtmlForPdf(attackPayloads[9]!)).toContain('<p>Письмо</p>');
    expect(sanitizeMailHtmlForPdf(attackPayloads[10]!)).toContain('<p>Тело</p>');
    expect(sanitizeMailHtmlForPdf(attackPayloads[11]!)).toContain('<p>Тело</p>');

    // Комментарий `<!-- <head> -->` и атрибут `<div title="<head>">` не перехватывают вставку `<style>`.
    expect(printHtml('<!-- <head> --><head><title>x</title></head><body>hi</body>')).toMatch(
      /^<html><head><meta charset="utf-8"><title>x<\/title><style>body\{background:#fff!important.*<\/style><\/head><body>hi<\/body><\/html>$/,
    );
    expect(printHtml('<div title="<head>"><head><title>x</title></head><body>hi</body>')).toMatch(
      /^<html><head><meta charset="utf-8"><style>body\{background:#fff!important.*<\/style><\/head><body><div title="&lt;head&gt;">/,
    );
  });

  it('фильтрует on*, srcdoc/formaction/ping/xmlns и опасные URL-схемы, сохраняя безопасное письмо', () => {
    const dangerousAttrs = [
      '<img src="file:///tmp/secret.png" onerror="alert(1)" srcset="file:///tmp/a 1x">',
      '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
      '<img src="data:text/html,<script>1</script>">',
      '<img src="../other-job/secret.png">',
      '<img src="/etc/passwd">',
      '<a href="java\tscript:alert(1)" ping="https://evil" onclick="x()">Клик</a>',
      '<a href="vbscript:msgbox(1)">VB</a>',
      '<a href="blob:https://example.com/1">Blob</a>',
      '<a href="filesystem:file:///tmp/x">FS</a>',
      '<form action="file:///tmp/" xmlns="http://www.w3.org/1999/xhtml"><button formaction="javascript:1">OK</button></form>',
      '<div background="file:///tmp/bg.png" srcdoc="<script>1</script>">Блок</div>',
    ].join('');
    const cleaned = sanitizeMailHtmlForPdf(dangerousAttrs);
    expect(cleaned).not.toContain('file:///tmp');
    expect(cleaned).not.toContain('javascript:');
    expect(cleaned).not.toContain('vbscript:');
    expect(cleaned).not.toContain('blob:');
    expect(cleaned).not.toContain('filesystem:');
    expect(cleaned).not.toContain('svg+xml');
    expect(cleaned).not.toContain('data:text/html');
    expect(cleaned).not.toContain('../other-job');
    expect(cleaned).not.toContain('/etc/passwd');
    expect(cleaned).not.toContain('onerror');
    expect(cleaned).not.toContain('onclick');
    expect(cleaned).not.toContain('srcdoc');
    expect(cleaned).not.toContain('formaction');
    expect(cleaned).not.toContain('ping=');
    expect(cleaned).not.toContain('xmlns');
    expect(cleaned).toContain('Блок');

    // Обычное деловое письмо рендерится чисто с сохранением текста, таблицы, локальных картинок и ссылок.
    const normalLetter = [
      '<!doctype html><html><head><meta charset="utf-8"><style>body{color:black}</style></head>',
      '<body><p>Уважаемые коллеги!</p>',
      '<table><tr><td>Договор № 15</td><td>12.05.2026</td></tr></table>',
      '<img src="img-0.png" alt="Подпись">',
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="Пиксель">',
      '<a href="https://nodus.by/docs">Документы</a>',
      '<a href="mailto:office@passat.by">Почта</a>',
      '<a href="tel:+375291234567">Телефон</a>',
      '<a href="#top">Вверх</a>',
      '</body></html>',
    ].join('');
    const printedNormal = printHtml(normalLetter);
    expect(printedNormal).toContain('<meta charset="utf-8">');
    expect(printedNormal).toContain('<style>body{color:black}</style>');
    expect(printedNormal).toContain('Уважаемые коллеги!');
    expect(printedNormal).toContain(
      '<table><tbody><tr><td>Договор № 15</td><td>12.05.2026</td></tr></tbody></table>',
    );
    expect(printedNormal).toContain('<img src="img-0.png" alt="Подпись">');
    expect(printedNormal).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(printedNormal).toContain('<a href="https://nodus.by/docs">Документы</a>');
    expect(printedNormal).toContain('<a href="mailto:office@passat.by">Почта</a>');
    expect(printedNormal).toContain('<a href="tel:+375291234567">Телефон</a>');
    expect(printedNormal).toContain('<a href="#top">Вверх</a>');
    assertNoDangerousNodesAfterReparse(printedNormal, normalLetter);
  });
});
