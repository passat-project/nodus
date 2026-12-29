import { describe, expect, it } from 'vitest';

import {
  extractMarkdownToc,
  extractPlainTextFromMarkdown,
  slugifyKbText,
  splitMarkdownIntoSections,
} from './markdown-sections.js';

describe('markdown-sections (#1208)', () => {
  it('транслитерирует кириллицу и нормализует slug', () => {
    expect(slugifyKbText('Руководство по Nodus!')).toBe('rukovodstvo-po-nodus');
    expect(slugifyKbText('   ')).toBe('section');
    expect(slugifyKbText('Очень длинный заголовок', 10)).toBe('ochen-dlin');
  });

  it('разбивает документ по H1-H3 с хлебными крошками и уникальными якорями', () => {
    const md = [
      'Вводный абзац.',
      '',
      '# Начало работы',
      'Текст главы 1.',
      '',
      '## Введение',
      'Первый блок введения.',
      '',
      '### Детали **важные**',
      '```bash',
      '# комментарий внутри кода не является заголовком',
      '```',
      '',
      '## Введение',
      'Повторный заголовок получает суффикс -2.',
    ].join('\n');

    const sections = splitMarkdownIntoSections(md);
    expect(sections.map((s) => ({ id: s.id, level: s.level, title: s.title }))).toEqual([
      { id: 'intro', level: 0, title: '' },
      { id: 'nachalo-raboty', level: 1, title: 'Начало работы' },
      { id: 'vvedenie', level: 2, title: 'Введение' },
      { id: 'detali-vazhnye', level: 3, title: 'Детали важные' },
      { id: 'vvedenie-2', level: 2, title: 'Введение' },
    ]);
    expect(sections[3]?.breadcrumbs).toEqual(['Начало работы', 'Введение', 'Детали важные']);
    expect(sections[4]?.breadcrumbs).toEqual(['Начало работы', 'Введение']);
    expect(sections[3]?.bodyMarkdown).toContain('# комментарий внутри кода');
  });

  it('извлекает TOC только из заголовков H1-H3', () => {
    const toc = extractMarkdownToc('Вступление\n\n## Раздел А\nТекст\n### Подраздел Б');
    expect(toc).toEqual([
      { id: 'razdel-a', level: 2, title: 'Раздел А' },
      { id: 'podrazdel-b', level: 3, title: 'Подраздел Б' },
    ]);
  });

  it('очищает цветовые расширения {c:...}, {bg:...}, ++ и HTML-сущности в TOC (#1917)', () => {
    const md = [
      '## Вопросы &amp; ответы',
      '## {c:red}Важный раздел{/c}',
      '### {bg:yellow}++Выделенный++ &gt; пункт &#39;А&#39;{/bg}',
      '### Заголовок \\& экранирование',
      '### Защита &constructor; и &toString;',
    ].join('\n\n');
    const toc = extractMarkdownToc(md);
    expect(toc).toEqual([
      { id: 'voprosy-otvety', level: 2, title: 'Вопросы & ответы' },
      { id: 'vazhnyy-razdel', level: 2, title: 'Важный раздел' },
      { id: 'vydelennyy-punkt-a', level: 3, title: "Выделенный > пункт 'А'" },
      { id: 'zagolovok-ekranirovanie', level: 3, title: 'Заголовок & экранирование' },
      {
        id: 'zaschita-constructor-i-tostring',
        level: 3,
        title: 'Защита &constructor; и &toString;',
      },
    ]);
  });

  it('очищает Markdown в plain-text без nodus-file:// и разметки', () => {
    const md = [
      '> [!NOTE]',
      '> Важная **подсказка** по [задачам](/tasks).',
      '',
      '![Схема экрана](nodus-file://8f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e11)',
      '',
      '| Поле | Значение |',
      '| --- | --- |',
      '| Срок | 2 дня |',
    ].join('\n');

    const text = extractPlainTextFromMarkdown(md);
    expect(text).toContain('Важная подсказка по задачам.');
    expect(text).toContain('Схема экрана');
    expect(text).not.toContain('nodus-file://');
    expect(text).not.toContain('[!NOTE]');
    expect(text).not.toContain('---');
    expect(extractPlainTextFromMarkdown(md, 20).length).toBeLessThanOrEqual(20);
  });

  it('сохраняет экранированные ведущие # и + в plain-text и снимает обычную разметку (#1790)', () => {
    expect(extractPlainTextFromMarkdown('\\# Заголовок')).toBe('# Заголовок');
    expect(extractPlainTextFromMarkdown('\\## Два')).toBe('## Два');
    expect(extractPlainTextFromMarkdown('\\+ Пункт')).toBe('+ Пункт');
    expect(extractPlainTextFromMarkdown('\\#### Четыре')).toBe('#### Четыре');
    expect(extractPlainTextFromMarkdown('> \\# В цитате')).toBe('# В цитате');
    expect(extractPlainTextFromMarkdown('\\- Минус')).toBe('- Минус');
    expect(extractPlainTextFromMarkdown('\\* Звёздочка')).toBe('* Звёздочка');
    expect(extractPlainTextFromMarkdown('\\-')).toBe('-');
    expect(extractPlainTextFromMarkdown('\\*')).toBe('*');
    expect(extractPlainTextFromMarkdown('10\\. 1257-ССР-1')).toBe('10. 1257-ССР-1');
    expect(extractPlainTextFromMarkdown('11\\) ВОС-1')).toBe('11) ВОС-1');
    expect(extractPlainTextFromMarkdown('10\\.')).toBe('10.');
    expect(extractPlainTextFromMarkdown('# Заголовок')).toBe('Заголовок');
    expect(extractPlainTextFromMarkdown('## Раздел')).toBe('Раздел');
    expect(extractPlainTextFromMarkdown('+ Пункт')).toBe('Пункт');
  });

  it('работает за линейное время O(N) без ReDoS на adversarial-строках большого размера', () => {
    const samples = [
      `# ${'#'.repeat(200_000)}x`,
      `${' '.repeat(200_000)}x`,
      '![a]('.repeat(50_000),
      '[a]('.repeat(50_000),
      `${'['.repeat(100_000)}]`,
    ];

    const startedAt = Date.now();
    for (const sample of samples) {
      splitMarkdownIntoSections(sample);
      extractPlainTextFromMarkdown(sample);
    }
    expect(Date.now() - startedAt).toBeLessThan(1_500);
  });
});
