import { describe, expect, it, vi } from 'vitest';
import { MESSAGE_TEXT_MAX_LENGTH } from '@nodus/contracts';

import {
  containsMarkdownTable,
  convertTsvToMarkdownTable,
  hasTableNode,
  isOversizedHtmlTable,
  resolveTablePasteMarkdown,
  tryHandleTablePaste,
} from './rich-chat-table-paste.js';

describe('containsMarkdownTable', () => {
  it('распознаёт чистую GFM-таблицу и таблицу с выравниванием', () => {
    expect(containsMarkdownTable('| ФИО | Отдел |\n| --- | --- |\n| Иванов | ОКР |')).toBe(true);
    expect(containsMarkdownTable('| A | B | C |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |')).toBe(
      true,
    );
    expect(containsMarkdownTable('A | B\n--- | ---\n1 | 2')).toBe(true);
  });

  it('распознаёт таблицу внутри ответа ИИ-агента с вступлением и выводом', () => {
    const answer = [
      'Вот список сотрудников:',
      '',
      '| ФИО | Подразделение | Телефон |',
      '| --- | --- | --- |',
      '| Иванов И.И. | ГИП | +375 29 111-11-11 |',
      '',
      'Если нужно — добавлю почты.',
    ].join('\n');
    expect(containsMarkdownTable(answer)).toBe(true);
  });

  it('не срабатывает на обычный текст и на таблицу внутри блока кода', () => {
    expect(containsMarkdownTable('Просто текст | с разделителем')).toBe(false);
    expect(containsMarkdownTable('```md\n| A | B |\n| --- | --- |\n| 1 | 2 |\n```')).toBe(false);
    expect(containsMarkdownTable('~~~\n| A | B |\n| --- | --- |\n~~~')).toBe(false);
  });
});

describe('convertTsvToMarkdownTable', () => {
  it('конвертирует TSV в корректную GFM-таблицу с экранированием |', () => {
    const tsv = 'Имя\tПримечание\nИванов\tСектор A | B\nПетров\tОК\n';
    expect(convertTsvToMarkdownTable(tsv)).toBe(
      [
        '| Имя | Примечание |',
        '| --- | --- |',
        '| Иванов | Сектор A \\| B |',
        '| Петров | ОК |',
      ].join('\n'),
    );
  });

  it('дополняет короткие строки пустыми ячейками', () => {
    const tsv = 'A\tB\tC\n1\t2\n';
    expect(convertTsvToMarkdownTable(tsv)).toBe(
      ['| A | B | C |', '| --- | --- | --- |', '| 1 | 2 |  |'].join('\n'),
    );
  });

  it('отклоняет одиночную строку, текст с редким табом и слишком большие фрагменты', () => {
    expect(convertTsvToMarkdownTable('Одна\tстрока')).toBeNull();
    expect(convertTsvToMarkdownTable('Обычный\nтекст\nбез\nтаблицы\nа\tб')).toBeNull();
    const tooManyRows = Array.from({ length: 201 }, (_, i) => `a${i}\tb${i}`).join('\n');
    expect(convertTsvToMarkdownTable(tooManyRows)).toBeNull();
    const huge = `| A | B |\n| --- | --- |\n${'| 1 | 2 |\n'.repeat(4000)}`;
    expect(resolveTablePasteMarkdown(huge, '')).toBeNull();
  });
});

describe('resolveTablePasteMarkdown', () => {
  it('не перехватывает буфер, если в text/html уже есть <table>', () => {
    const plain = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(resolveTablePasteMarkdown(plain, '<table><tr><td>1</td></tr></table>')).toBeNull();
  });

  it('возвращает Markdown-таблицу или конвертированный TSV при отсутствии HTML-таблицы', () => {
    const md = 'Вступление\n| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(resolveTablePasteMarkdown(md, '<p>plain</p>')).toBe(md);
    expect(resolveTablePasteMarkdown('A\tB\n1\t2', '')).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |');
    expect(resolveTablePasteMarkdown('Обычное сообщение', '')).toBeNull();
  });

  it('отклоняет аномально глубокие цитаты и слишком большие HTML-таблицы', () => {
    const deepQuotes = `${'> '.repeat(20)}\n| A | B |\n| --- | --- |`;
    expect(resolveTablePasteMarkdown(deepQuotes, '')).toBeNull();
    expect(isOversizedHtmlTable('<table><tr><td>ok</td></tr></table>')).toBe(false);
    const hugeHtml = `<table>${'<tr><td>x</td></tr>'.repeat(201)}</table>`;
    expect(isOversizedHtmlTable(hugeHtml)).toBe(true);
  });
});

describe('hasTableNode', () => {
  it('находит вложенный узел table в JSONContent итеративно', () => {
    expect(hasTableNode({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'table' }] })).toBe(
      true,
    );
    expect(hasTableNode({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe(false);
    expect(hasTableNode(null)).toBe(false);
  });
});

describe('tryHandleTablePaste', () => {
  it('вставляет распознанную таблицу, перехватывает oversized HTML и переживает исключение parse', () => {
    const insertContent = vi.fn().mockReturnValue({ run: () => true });
    const preventDefault = vi.fn();
    const editor = {
      markdown: { parse: () => ({ content: [{ type: 'table' }] }) },
      chain: () => ({ focus: () => ({ insertContent }) }),
    };
    expect(
      tryHandleTablePaste(editor, { preventDefault }, '| A | B |\n| --- | --- |\n| 1 | 2 |', ''),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(insertContent).toHaveBeenCalledWith([{ type: 'table' }]);

    const htmlHuge = `<table>${'<tr><td>x</td></tr>'.repeat(201)}</table>`;
    expect(tryHandleTablePaste(editor, { preventDefault }, 'fallback', htmlHuge)).toBe(true);
    expect(insertContent).toHaveBeenCalledWith({ type: 'text', text: 'fallback' });

    const brokenEditor = {
      markdown: {
        parse: () => {
          throw new RangeError('boom');
        },
      },
      chain: () => ({ focus: () => ({ insertContent }) }),
    };
    expect(
      tryHandleTablePaste(
        brokenEditor,
        { preventDefault },
        '| A | B |\n| --- | --- |\n| 1 | 2 |',
        '',
      ),
    ).toBe(false);
  });

  it('обрезает fallback сверхкрупной HTML-таблицы без разрыва суррогатной пары (#1702)', () => {
    const insertContent = vi.fn().mockReturnValue({ run: () => true });
    const preventDefault = vi.fn();
    const editor = {
      chain: () => ({ focus: () => ({ insertContent }) }),
    };
    const htmlHuge = `<table>${'<tr><td>x</td></tr>'.repeat(201)}</table>`;
    // Эмодзи занимает 2 UTF-16 code units и приходится ровно на границу 16000.
    const plain = `${'a'.repeat(MESSAGE_TEXT_MAX_LENGTH - 1)}😀хвост`;
    expect(tryHandleTablePaste(editor, { preventDefault }, plain, htmlHuge)).toBe(true);
    const text = (insertContent.mock.calls[0]![0] as { text: string }).text;
    expect(text).toBe('a'.repeat(MESSAGE_TEXT_MAX_LENGTH - 1));
    expect(text.length).toBeLessThanOrEqual(MESSAGE_TEXT_MAX_LENGTH);
    expect(text.charCodeAt(text.length - 1)).toBe('a'.charCodeAt(0));
  });
});
