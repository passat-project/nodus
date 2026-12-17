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
});
