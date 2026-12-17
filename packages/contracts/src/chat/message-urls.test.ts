import { describe, expect, it } from 'vitest';

import { extractHttpUrlsFromText, firstHttpUrlFromText } from './message-urls.js';

describe('extractHttpUrlsFromText (#1643)', () => {
  it('извлекает голые HTTP(S)-ссылки и срезает хвостовую пунктуацию', () => {
    expect(extractHttpUrlsFromText('Смотрите https://example.com/doc')).toEqual([
      'https://example.com/doc',
    ]);
    expect(extractHttpUrlsFromText('Сначала http://a.dev/x, потом https://b.dev/y конец')).toEqual([
      'http://a.dev/x',
      'https://b.dev/y',
    ]);
    expect(extractHttpUrlsFromText('(см. https://example.com/b)')).toEqual([
      'https://example.com/b',
    ]);
    expect(extractHttpUrlsFromText('ссылка "https://example.com/c"')).toEqual([
      'https://example.com/c',
    ]);
  });

  it('сохраняет сбалансированные скобки внутри голого URL', () => {
    expect(extractHttpUrlsFromText('Статья: (https://en.wikipedia.org/wiki/Foo_(bar))')).toEqual([
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ]);
  });

  it('разбирает автолинки Tiptap [url](url) без склейки двух адресов (регрессия GitHub)', () => {
    const md =
      '[https://github.com/passat-project/nodus/issues/1576](https://github.com/passat-project/nodus/issues/1576)';
    expect(extractHttpUrlsFromText(md)).toEqual([
      'https://github.com/passat-project/nodus/issues/1576',
    ]);
    expect(firstHttpUrlFromText(md)).toBe('https://github.com/passat-project/nodus/issues/1576');
  });

  it('разбирает автолинки Tiptap с экранированным подчёркиванием в label (регрессия Google Docs)', () => {
    const md =
      '[https://docs.google.com/document/d/1XNphnPQXgXZcAOSA20rHG\\_ELiCWieZrDz4b9EZmRB-4/edit?usp=sharing](https://docs.google.com/document/d/1XNphnPQXgXZcAOSA20rHG_ELiCWieZrDz4b9EZmRB-4/edit?usp=sharing)';
    const expected =
      'https://docs.google.com/document/d/1XNphnPQXgXZcAOSA20rHG_ELiCWieZrDz4b9EZmRB-4/edit?usp=sharing';
    expect(extractHttpUrlsFromText(md)).toEqual([expected]);
    expect(firstHttpUrlFromText(md)).toBe(expected);
  });

  it('берёт именно destination у Markdown-ссылки [label](url), игнорируя подмену в label', () => {
    expect(
      extractHttpUrlsFromText('[https://fake.example.com](https://real.example.com/page)'),
    ).toEqual(['https://real.example.com/page']);
    expect(
      extractHttpUrlsFromText('[Документ [2026]](https://example.com/doc_(v2) "Отчёт")'),
    ).toEqual(['https://example.com/doc_(v2)']);
    expect(extractHttpUrlsFromText('[Ссылка](<https://example.com/a(b)>)')).toEqual([
      'https://example.com/a(b)',
    ]);
  });

  it('не вытягивает URL из не-http Markdown-конструкций (упоминания, сущности, javascript)', () => {
    const text =
      '@[https://spoof.example.com](user:00000000-0000-4000-8000-000000000001) ' +
      '[https://spoof2.example.com](javascript:alert(1)) ' +
      '[portal://task/1](?cards=task:1) ' +
      'и [нормальная](https://ok.example.com)';
    expect(extractHttpUrlsFromText(text)).toEqual(['https://ok.example.com']);
  });

  it('разбирает GFM-автоссылки <https://...> и не ломается на незакрытых скобках', () => {
    expect(extractHttpUrlsFromText('См. <https://example.com/gfm> далее')).toEqual([
      'https://example.com/gfm',
    ]);
    expect(
      extractHttpUrlsFromText('[незакрытая заметка\nВот [ссылка](https://example.com/ok)'),
    ).toEqual(['https://example.com/ok']);
    expect(extractHttpUrlsFromText('[текст](https://example.com/unclosed')).toEqual([
      'https://example.com/unclosed',
    ]);
  });

  it('игнорирует URL внутри inline-кода и fenced-блоков кода', () => {
    const text =
      'Смотри [сайт](https://ok.example.com) и `[https://a.dev](https://b.dev)`\n```\nhttps://block.example.com\n```';
    expect(extractHttpUrlsFromText(text)).toEqual(['https://ok.example.com']);
  });

  it('соблюдает лимит maxUrls и сохраняет дубликаты в порядке появления', () => {
    expect(extractHttpUrlsFromText('https://a.dev и https://a.dev')).toEqual([
      'https://a.dev',
      'https://a.dev',
    ]);
    const text = Array.from({ length: 120 }, () => 'https://example.com').join(' ');
    expect(extractHttpUrlsFromText(text)).toHaveLength(50);
    expect(extractHttpUrlsFromText(text, 3)).toHaveLength(3);
  });

  it('возвращает null для текста без ссылок в firstHttpUrlFromText', () => {
    expect(firstHttpUrlFromText('')).toBeNull();
    expect(firstHttpUrlFromText('обычный текст example.com без схемы')).toBeNull();
  });

  it('линейное время O(n) на adversarial-строках 4000 символов (защита от DoS event loop)', () => {
    const payloads = [
      'https://a' + ')'.repeat(3991),
      'https://a' + ']'.repeat(3991),
      '['.repeat(4000),
      '['.repeat(2000) + ']'.repeat(2000),
      '[a]('.repeat(1000),
      '[a]('.repeat(999) + ')',
      '[a](b ('.repeat(570),
      '[a](b ('.repeat(500) + ')',
      '[a](('.repeat(500) + ')',
      '[a](b "'.repeat(500),
      '[a](https://'.repeat(330) + ' "x")',
      '[]('.repeat(999) + ' !' + ')'.repeat(999),
      '[a](<'.repeat(800),
    ];
    expect(extractHttpUrlsFromText(payloads[0]!)).toEqual(['https://a']);
    expect(extractHttpUrlsFromText(payloads[1]!)).toEqual(['https://a']);
    const started = performance.now();
    for (const payload of payloads) {
      for (let i = 0; i < 10; i += 1) {
        extractHttpUrlsFromText(payload);
      }
    }
    const elapsedMs = performance.now() - started;
    // 130 вызовов по 4000 символов в O(n) укладываются в десятки мс даже под v8 coverage
    // (в O(n²) это занимало бы несколько секунд и гарантированно превышало порог).
    expect(elapsedMs).toBeLessThan(1500);
  });
});
