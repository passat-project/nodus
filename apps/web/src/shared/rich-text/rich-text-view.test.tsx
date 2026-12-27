// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { openCardMock } = vi.hoisted(() => ({ openCardMock: vi.fn() }));
vi.mock('../lib/card-bridge.js', () => ({ openCardViaBridge: openCardMock }));

import { RichTextView } from './rich-text-view.js';

afterEach(() => {
  cleanup();
  openCardMock.mockReset();
});

describe('RichTextView (расширенный безопасный Markdown + XSS)', () => {
  it('рендерит жирный, курсив, подчёркивание, зачёркивание, цвета и маркеры', () => {
    const md =
      '**Жирный** *курсив* ++подчёркнутый++ ~~зачёркнутый~~ {c:red}красный{/c} {bg:yellow}маркер{/bg} ==жёлтый==';
    const { container } = render(<RichTextView markdown={md} density="chat" />);

    expect(container.querySelector('strong')?.textContent).toBe('Жирный');
    expect(container.querySelector('em')?.textContent).toBe('курсив');
    expect(container.querySelector('u[data-rt-u]')?.textContent).toBe('подчёркнутый');
    expect(container.querySelector('del')?.textContent).toBe('зачёркнутый');
    expect(container.querySelector('span[data-rt-color="red"]')?.textContent).toBe('красный');

    const marks = container.querySelectorAll('mark[data-rt-bg="yellow"]');
    expect(marks).toHaveLength(2);
    expect(marks[0]?.textContent).toBe('маркер');
    expect(marks[1]?.textContent).toBe('жёлтый');
  });

  it('поддерживает вложенное форматирование и @упоминания', () => {
    const uid = '550e8400-e29b-41d4-a716-446655440000';
    const md = `{bg:yellow}{c:red}**Срочно** @[Иван](user:${uid}){/c}{/bg}`;
    const { container } = render(
      <RichTextView
        markdown={md}
        density="chat"
        enableMentions
        renderMention={(id, label) => (
          <span data-testid="mention" data-id={id}>
            {label}
          </span>
        )}
      />,
    );

    expect(container.querySelector('mark[data-rt-bg="yellow"]')).not.toBeNull();
    expect(container.querySelector('span[data-rt-color="red"]')).not.toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('Срочно');
    const mention = screen.getByTestId('mention');
    expect(mention.getAttribute('data-id')).toBe(uid);
    expect(mention.textContent).toBe('Иван');
  });

  it('блокирует сырой HTML, javascript-ссылки, произвольные цвета и внешние изображения (XSS)', () => {
    const malicious = [
      '<script>alert(1)</script>',
      '<img src="https://evil.example/pixel.png" onerror="alert(1)" />',
      '![трекер](https://evil.example/track.gif)',
      '[клик](javascript:alert(1))',
      '{c:#ff0000}поддельный цвет{/c}',
      '{bg:expression(1)}инъекция{/bg}',
    ].join('\n');

    const { container } = render(<RichTextView markdown={malicious} density="card" />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    const links = Array.from(container.querySelectorAll('a'));
    for (const a of links) {
      expect(a.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
    expect(container.querySelector('[data-rt-color="#ff0000"]')).toBeNull();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('не ломает код и инженерные выражения с == и ++', () => {
    const md = 'Проверка `a == b` и C++ и a == b';
    const { container } = render(<RichTextView markdown={md} density="chat" />);

    expect(container.querySelector('code')?.textContent).toBe('a == b');
    expect(container.querySelector('u')).toBeNull();
    expect(container.querySelector('mark')).toBeNull();
  });

  it('рендерит заголовки, списки, чек-листы, цитаты, таблицы, блок кода, hr и ссылки карточек', () => {
    const taskId = '11111111-1111-4111-8111-111111111111';
    const md = [
      '# H1',
      '## H2',
      '### H3',
      '- пункт 1',
      '1. шаг 1',
      '- [x] готово',
      '> цитата',
      '```ts\nconst x = 1;\n```',
      '| A | B |\n| --- | --- |\n| 1 | 2 |',
      '---',
      `[Задача](?cards=task:${taskId}) и [Сайт](https://example.com) и [Плохая](//evil.example/x)`,
    ].join('\n\n');

    const { container } = render(<RichTextView markdown={md} density="article" />);

    expect(container.querySelector('h1')?.textContent).toBe('H1');
    expect(container.querySelector('h2')?.textContent).toBe('H2');
    expect(container.querySelector('h3')?.textContent).toBe('H3');
    expect(container.querySelector('ol li')?.textContent).toBe('шаг 1');
    expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
    expect(container.querySelector('blockquote')?.textContent).toContain('цитата');
    expect(container.querySelector('pre code')?.textContent).toContain('const x = 1;');
    expect(container.querySelector('table th')?.textContent).toBe('A');
    expect(container.querySelector('table td')?.textContent).toBe('1');
    expect(container.querySelector('hr')).not.toBeNull();

    // Внутренняя ссылка ?cards=task:... открывается через card-bridge, внешняя — в новой вкладке.
    const cardLink = screen.getByRole('link', { name: 'Задача' });
    fireEvent.click(cardLink);
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'task', id: taskId });

    const extLink = screen.getByRole('link', { name: 'Сайт' });
    expect(extLink.getAttribute('target')).toBe('_blank');
    expect(screen.queryByRole('link', { name: 'Плохая' })).toBeNull();
  });

  it('отсекает irc/xmpp/protocol-relative схемы и не падает на глубокой вложенности (security #720)', () => {
    const badSchemes = '[a](irc://evil.com/ch) [b](xmpp:u@evil.com) [c](/\\evil.com)';
    const { container } = render(<RichTextView markdown={badSchemes} density="chat" />);
    expect(container.querySelectorAll('a')).toHaveLength(0);

    // Глубоко вложенные и незакрытые теги разбираются итеративно O(N) без RangeError.
    // Порог 5000 мс учитывает накладные расходы React+jsdom на 2-ядерных CI-раннерах
    // (квадратичная деградация на 30k тегов падает по RangeError или десяткам секунд).
    const deep = '{c:red}'.repeat(15_000) + 'ok' + '{/c}'.repeat(15_000);
    const t0 = performance.now();
    const { container: deepRoot } = render(<RichTextView markdown={deep} density="article" />);
    expect(deepRoot.textContent).toContain('ok');
    expect(performance.now() - t0).toBeLessThan(5000);

    const unclosed = '{c:red}'.repeat(20_000);
    const t1 = performance.now();
    render(<RichTextView markdown={unclosed} density="article" />);
    expect(performance.now() - t1).toBeLessThan(5000);
  });

  it('не трактует ведущие # и + как скрытую разметку в чате и карточке (#1790)', () => {
    const chat = render(
      <RichTextView markdown={'# Заголовок\n\n## Второй\n\n+ Плюс\n\n- Минус'} density="chat" />,
    );
    expect(chat.container.querySelector('h1')).toBeNull();
    expect(chat.container.querySelector('h2')).toBeNull();
    expect(chat.container.textContent).toContain('# Заголовок');
    expect(chat.container.textContent).toContain('## Второй');
    expect(chat.container.textContent).toContain('+ Плюс');
    expect(chat.container.querySelectorAll('ul li')).toHaveLength(1);
    expect(chat.container.querySelector('ul li')?.textContent).toBe('Минус');
    cleanup();

    const card = render(
      <RichTextView
        markdown={'# H1\n\n## H2\n\n### H3\n\n#### H4\n\n+ Плюс\n\n- Минус'}
        density="card"
      />,
    );
    expect(card.container.querySelector('h1')).toBeNull();
    expect(card.container.querySelector('h2')?.textContent).toBe('H2');
    expect(card.container.querySelector('h3')?.textContent).toBe('H3');
    expect(card.container.textContent).toContain('# H1');
    expect(card.container.textContent).toContain('#### H4');
    expect(card.container.textContent).toContain('+ Плюс');
    expect(card.container.querySelectorAll('ul li')).toHaveLength(1);
    expect(card.container.querySelector('ul li')?.textContent).toBe('Минус');
  });

  it('рендерит экранированные \\# и \\+ из сохранённого Markdown без слэша и потерь (#1790)', () => {
    const { container } = render(
      <RichTextView markdown={'\\# Заголовок\n\n\\+ Пункт\n\n\\## Два'} density="chat" />,
    );
    expect(container.querySelector('h1')).toBeNull();
    expect(container.querySelector('h2')).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
    expect(container.textContent).toContain('# Заголовок');
    expect(container.textContent).toContain('+ Пункт');
    expect(container.textContent).toContain('## Два');
    expect(container.textContent).not.toContain('\\');
  });

  it('рендерит два маркера подряд внутри одного слова без пробела и без горизонтального padding (#1296)', () => {
    const { container } = render(
      <RichTextView markdown="{bg:yellow}при{/bg}{bg:green}вет{/bg}" density="chat" />,
    );
    const p = container.querySelector('p')!;
    expect(p.textContent).toBe('привет');
    const marks = Array.from(p.querySelectorAll('mark[data-rt-bg]'));
    expect(marks).toHaveLength(2);
    expect(marks[0]?.getAttribute('data-rt-bg')).toBe('yellow');
    expect(marks[1]?.getAttribute('data-rt-bg')).toBe('green');
    expect(marks[0]?.nextSibling).toBe(marks[1]);

    // Регрессионный страж CSS: горизонтальный padding у маркеров создаёт «ложный пробел» на стыке.
    const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), 'rich-text.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\[data-rt-bg='purple'\]\s*\{[^}]*padding:\s*0;/);
    expect(css).not.toMatch(/\[data-rt-bg='purple'\]\s*\{[^}]*padding:\s*0\s+[1-9]/);
  });

  it('сохраняет переносы <br> / <br /> в многострочных ячейках GFM-таблиц без XSS (#1917)', () => {
    const md = [
      '| Показатель | Значение |',
      '| --- | --- |',
      '| Сумма | 100<br>200<br />300 |',
      '| Безопасность | A<br onclick="alert(1)">B |',
    ].join('\n');
    const { container } = render(<RichTextView markdown={md} density="card" />);
    const cells = Array.from(container.querySelectorAll('td'));
    expect(cells[1]?.querySelectorAll('br')).toHaveLength(2);
    expect(cells[1]?.innerHTML).toMatch(/100<br>\s*200<br>\s*300/);
    // Тег `<br>` с атрибутом `onclick` отбрасывается (никакого XSS и rehype-raw).
    expect(cells[3]?.querySelector('br')).toBeNull();
    expect(container.querySelector('[onclick]')).toBeNull();
  });
});
