import { describe, expect, it } from 'vitest';

import {
  escapePlainTextToMarkdown,
  stripCodeFromMarkdown,
  stripRichTextExtensions,
  stripRichTextKeepLines,
  stripRichTextToPlain,
} from './rich-text-plain.js';
import { isRichTextColor, RICH_TEXT_COLORS } from './rich-text.schemas.js';

describe('rich-text.schemas', () => {
  it('валидирует только закрытую палитру из 7 семантических цветов', () => {
    for (const tone of RICH_TEXT_COLORS) {
      expect(isRichTextColor(tone)).toBe(true);
    }
    expect(isRichTextColor('#ff0000')).toBe(false);
    expect(isRichTextColor('rgb(0,0,0)')).toBe(false);
    expect(isRichTextColor('javascript:alert(1)')).toBe(false);
    expect(isRichTextColor('cyan')).toBe(false);
  });
});

describe('stripRichTextExtensions', () => {
  it('снимает цвета текста, маркеры и подчёркивание, сохраняя содержимое', () => {
    expect(stripRichTextExtensions('{c:red}Срочно{/c} и {bg:yellow}проверить{/bg}')).toBe(
      'Срочно и проверить',
    );
    expect(stripRichTextExtensions('++подчёркнутый++ и ==маркер==')).toBe('подчёркнутый и маркер');
    expect(stripRichTextExtensions('{bg:yellow}{c:red}Комбо{/c}{/bg}')).toBe('Комбо');
  });

  it('не трогает математику, C++, == с пробелами и содержимое блоков кода', () => {
    expect(stripRichTextExtensions('a == b и C++')).toBe('a == b и C++');
    expect(stripRichTextExtensions('`{c:red}code{/c}` и `++x++`')).toBe(
      '`{c:red}code{/c}` и `++x++`',
    );
    expect(stripRichTextExtensions('```\n{c:red}raw{/c}\n```')).toBe('```\n{c:red}raw{/c}\n```');
  });

  it('игнорирует неизвестные цветовые теги (не из белого списка)', () => {
    expect(stripRichTextExtensions('{c:magenta}текст{/c}')).toBe('{c:magenta}текст');
  });
});

describe('stripRichTextToPlain', () => {
  it('очищает комбинацию упоминаний, расширений и GFM Markdown', () => {
    const input =
      '@[Иван](user:550e8400-e29b-41d4-a716-446655440000) **Срочно** ++сделать++ {c:red}до 18:00{/c} см. [проект](https://example.com)';
    expect(stripRichTextToPlain(input)).toBe('Иван Срочно сделать до 18:00 см. проект');
  });

  it('снимает заголовки, списки и цитаты в читаемый текст', () => {
    const input = '## План\n- первый\n- **второй**\n> важная цитата';
    expect(stripRichTextToPlain(input)).toContain('План');
    expect(stripRichTextToPlain(input)).toContain('первый');
    expect(stripRichTextToPlain(input)).toContain('второй');
    expect(stripRichTextToPlain(input)).toContain('важная цитата');
    expect(stripRichTextToPlain(input)).not.toContain('**');
    expect(stripRichTextToPlain(input)).not.toContain('##');
  });
});

describe('escapePlainTextToMarkdown', () => {
  it('экранирует инженерные строки и сохраняет токены упоминаний', () => {
    const input =
      '> 500 кПа\n- 150 мм\n# 150 мм\n2*3*4\n@[Иван](user:550e8400-e29b-41d4-a716-446655440000) проверь';
    const escaped = escapePlainTextToMarkdown(input);
    expect(escaped).toContain('\\> 500 кПа');
    expect(escaped).toContain('\\- 150 мм');
    expect(escaped).toContain('\\# 150 мм');
    expect(escaped).toContain('2\\*3\\*4');
    expect(escaped).toContain('@[Иван](user:550e8400-e29b-41d4-a716-446655440000)');
  });
});

describe('stripCodeFromMarkdown', () => {
  it('убирает fenced и inline код, оставляя обычные ссылки', () => {
    const input =
      'Ссылка https://ok.example.com и `https://inline.example.com`\n```\nhttps://block.example.com\n```';
    const stripped = stripCodeFromMarkdown(input);
    expect(stripped).toContain('https://ok.example.com');
    expect(stripped).not.toContain('https://inline.example.com');
    expect(stripped).not.toContain('https://block.example.com');
  });

  it('вырезает fenced-блоки кода на тильдах ~~~ без обратных кавычек', () => {
    const input = 'Видимая https://ok.example.com\n~~~\nhttps://tilde.example.com\n~~~';
    const stripped = stripCodeFromMarkdown(input);
    expect(stripped).toContain('https://ok.example.com');
    expect(stripped).not.toContain('https://tilde.example.com');
  });
});

describe('stripRichTextToPlain — безопасность и линейная сложность (#720)', () => {
  it('не пропускает синтетический токен упоминания, склеенный после снятия тегов', () => {
    expect(stripRichTextToPlain('@{c:red}[](user:all){/c}')).toBe('@');
    expect(stripRichTextToPlain('@++[]++(user:all)')).toBe('@');
    expect(
      stripRichTextToPlain('@{bg:yellow}[](user:550e8400-e29b-41d4-a716-446655440000){/bg}'),
    ).toBe('@');
  });

  it('линейно O(N) обрабатывает 100 КБ незакрытых ++ и == без деградации CPU', () => {
    const payload = '++a '.repeat(25_000);
    const start = performance.now();
    const out = stripRichTextToPlain(payload);
    const elapsedMs = performance.now() - start;
    expect(out.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(300);
  });

  it('сохраняет portal://project_node/<uuid> неповреждённым в plain-сниппетах (#1395)', () => {
    const id = '93c22594-32d9-405e-9624-d3388fd90a31';
    expect(stripRichTextToPlain(`См. папку portal://project_node/${id} и _курсив_`)).toBe(
      `См. папку portal://project_node/${id} и курсив`,
    );
  });

  it('вырезает строку-разделитель GFM-таблицы в превью и поиске', () => {
    const table = ['| ФИО | Отдел |', '| --- | :---: |', '| Иванов | ОКР |'].join('\n');
    expect(stripRichTextToPlain(table)).toBe('ФИО Отдел Иванов ОКР');
    expect(stripRichTextToPlain('A | B\n--- | ---\n1 | 2')).toBe('A B 1 2');
  });

  it('снимает экранирование ведущего плюса и # без потери знака и без слэша (#1753, #1790)', () => {
    expect(stripRichTextToPlain('\\+ ещё момент')).toBe('+ ещё момент');
    expect(stripRichTextToPlain('\\+ добавить\nвторая строка')).toBe('+ добавить вторая строка');
    expect(stripRichTextToPlain('> + ещё момент'.replace('+', '\\+'))).toBe('+ ещё момент');
    expect(stripRichTextToPlain('> > \\+ вложенная цитата')).toBe('+ вложенная цитата');
    expect(stripRichTextToPlain('\\# Заголовок')).toBe('# Заголовок');
    expect(stripRichTextToPlain('\\## Два')).toBe('## Два');
    expect(stripRichTextToPlain('> \\# В цитате')).toBe('# В цитате');
    expect(stripRichTextToPlain('\\- Минус')).toBe('- Минус');
    expect(stripRichTextToPlain('\\* Звёздочка')).toBe('* Звёздочка');
    expect(stripRichTextToPlain('\\-')).toBe('-');
    expect(stripRichTextToPlain('\\*')).toBe('*');
    expect(stripRichTextToPlain('\\+')).toBe('+');
    expect(stripRichTextToPlain('\\#')).toBe('#');
    expect(stripRichTextToPlain('> \\- В цитате')).toBe('- В цитате');
    expect(stripRichTextToPlain('2\\*3\\*4')).toBe('2*3*4');
    expect(stripRichTextKeepLines('\\+ ещё момент')).toBe('+ ещё момент');
    expect(stripRichTextKeepLines('\\# Заголовок')).toBe('# Заголовок');
    expect(stripRichTextKeepLines('\\## Два')).toBe('## Два');
  });
});
