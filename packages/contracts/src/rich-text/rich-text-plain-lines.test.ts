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
});
