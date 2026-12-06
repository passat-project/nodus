// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RichTextView } from './rich-text-view.js';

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
});
