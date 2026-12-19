import { describe, expect, it } from 'vitest';

import { stripRichTextKeepLines } from './rich-text-plain.js';

describe('stripRichTextKeepLines (#1699)', () => {
  it('снимает расширенную и GFM-разметку, сохраняя переносы строк', () => {
    const input = [
      '## План работ',
      '**Срочно**: проверить *узел* и ~~черновик~~',
      '++Подчёркнутый++ и ==маркер== и {c:red}важно{/c} и {bg:green}ок{/bg}',
      'См. [документ](https://example.com/doc)',
    ].join('\n');

    expect(stripRichTextKeepLines(input)).toBe(
      [
        'План работ',
        'Срочно: проверить узел и черновик',
        'Подчёркнутый и маркер и важно и ок',
        'См. документ',
      ].join('\n'),
    );
  });

  it('разворачивает экранированные символы из escapePlainTextToMarkdown', () => {
    const input = ['\\- 150 мм', '2\\*3\\*4', '1\\. первый пункт', '\\> 500 кПа', '\\# номер'].join(
      '\n',
    );

    expect(stripRichTextKeepLines(input)).toBe(
      ['- 150 мм', '2*3*4', '1. первый пункт', '> 500 кПа', '# номер'].join('\n'),
    );
  });

  it('сохраняет содержимое блоков кода, инлайн-кода и подчёркивания внутри идентификаторов', () => {
    const input = [
      'Переменная foo_bar_baz и код `a*b + _c_`',
      '```ts',
      'const value = x * y;',
      '```',
      'Готово',
    ].join('\n');

    expect(stripRichTextKeepLines(input)).toBe(
      ['Переменная foo_bar_baz и код a*b + _c_', 'const value = x * y;', 'Готово'].join('\n'),
    );
  });

  it('снимает токены упоминаний и защищён от склейки после очистки расширений', () => {
    const input =
      '@[Иван Петров](user:550e8400-e29b-41d4-a716-446655440000) проверьте @{c:red}[](user:all){/c}';
    expect(stripRichTextKeepLines(input)).toBe('Иван Петров проверьте @');
  });

  it('не оставляет тройные пустые строки и возвращает пустую строку для пустого входа', () => {
    expect(stripRichTextKeepLines('')).toBe('');
    expect(stripRichTextKeepLines('Абзац 1\n\n\n\nАбзац 2')).toBe('Абзац 1\n\nАбзац 2');
  });

  it('пропускает служебные заголовки выносок и сохраняет списки', () => {
    const input = ['> [!NOTE]', '> Текст заметки', '* Пункт А', '+ Пункт Б'].join('\n');
    expect(stripRichTextKeepLines(input)).toBe(
      ['Текст заметки', '- Пункт А', '- Пункт Б'].join('\n'),
    );
  });

  it('сохраняет обратные слэши внутри инлайн-кода и не разворачивает упоминания в блоках кода', () => {
    const input = [
      'Путь `\\\\server\\share` и регулярка `foo\\.bar` и `foo \\* bar`',
      '```txt',
      '@[Иван](user:all) \\- literal',
      '```',
    ].join('\n');
    expect(stripRichTextKeepLines(input)).toBe(
      [
        'Путь \\\\server\\share и регулярка foo\\.bar и foo \\* bar',
        '@[Иван](user:all) \\- literal',
      ].join('\n'),
    );
  });

  it('полностью снимает глубоко вложенные токены упоминаний (более 8 уровней)', () => {
    const nested = `${'@['.repeat(20)}x${'](user:all)'.repeat(20)}`;
    const cleaned = stripRichTextKeepLines(nested);
    expect(cleaned).not.toContain('](user:all)');
  });

  it('не склеивает пометки в квадратных скобках со следующей ссылкой и корректно чистит nodus-file://', () => {
    expect(stripRichTextKeepLines('[П-1] см. [документ](https://example.com)')).toBe(
      '[П-1] см. документ',
    );
    expect(stripRichTextKeepLines('[не ссылка] текст [документ](https://example.com)')).toBe(
      '[не ссылка] текст документ',
    );
    expect(stripRichTextKeepLines('Текст [прим.] далее [ссылка](https://example.com/a)')).toBe(
      'Текст [прим.] далее ссылка',
    );
    expect(stripRichTextKeepLines('[[внутр](https://example.com)')).toBe('[внутр');
    expect(
      stripRichTextKeepLines('См. [файл](nodus-file://550e8400-e29b-41d4-a716-446655440000)'),
    ).toBe('См. файл');
  });

  it('линейно обрабатывает длинные строки с # и [ без ReDoS', () => {
    const hashes = `${' '.repeat(5000)}${'#'.repeat(5000)}b`;
    const brackets = `${'['.repeat(5000)}](https://example.com)`;
    const start = Date.now();
    stripRichTextKeepLines(hashes);
    stripRichTextKeepLines(brackets);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
