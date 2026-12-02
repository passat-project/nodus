// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { extractMarkdownToc, KB_FILE_TOKEN_PREFIX } from '@nodus/contracts';

import { KbMarkdownView } from './kb-markdown-view.js';

/**
 * Юнит-тесты безопасности и рендера `KbMarkdownView` (#1208):
 * XSS-ссылки и HTML-теги вырезаются, внешние и чужие `nodus-file://` картинки блокируются,
 * подтверждённые файлы статьи рендерятся, выноски и дублирующиеся якоря TOC работают.
 */
describe('KbMarkdownView', () => {
  const fileId = '00000000-0000-4000-8000-00000000f001';
  const foreignFileId = '00000000-0000-4000-8000-00000000f999';

  it('блокирует внешние картинки и чужие nodus-file://, но рендерит подтверждённое вложение', () => {
    const md = [
      `![Своя](${KB_FILE_TOKEN_PREFIX}${fileId})`,
      `![Чужая](${KB_FILE_TOKEN_PREFIX}${foreignFileId})`,
      `![Внешняя](https://evil.example/tracker.png)`,
    ].join('\n\n');

    const { container } = render(
      <KbMarkdownView
        markdown={md}
        attachments={[
          {
            fileId,
            token: `${KB_FILE_TOKEN_PREFIX}${fileId}`,
            name: 'screen.png',
            mime: 'image/png',
            size: 1200,
            url: `/api/v1/files/${fileId}/content?exp=123&sig=abc`,
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        ]}
      />,
    );

    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute('src')).toBe(`/api/v1/files/${fileId}/content?exp=123&sig=abc`);
    expect(imgs[0]?.getAttribute('alt')).toBe('Своя');
  });

  it('вырезает опасные javascript:-ссылки, protocol-relative // и сырой HTML <script>', () => {
    const md = `[Клик](javascript:alert(1))\n\n[Фишинг](//evil.example/phish)\n\n<script>window.__xss=1</script>\n\nОбычный текст`;
    const { container } = render(<KbMarkdownView markdown={md} />);

    expect(container.querySelector('script')).toBeNull();
    const links = Array.from(container.querySelectorAll('a')).map(
      (a) => a.getAttribute('href') ?? '',
    );
    expect(links.every((href) => !href.includes('javascript:') && !href.startsWith('//'))).toBe(
      true,
    );
    expect(screen.getByText('Обычный текст')).toBeTruthy();
  });

  it('рендерит выноску GitHub Alert и уникальные якоря дублей заголовков TOC', () => {
    const md = ['## Введение', '', '> [!TIP]', '> Полезный совет команды', '', '## Введение'].join(
      '\n',
    );

    const { container } = render(<KbMarkdownView markdown={md} />);

    const callout = container.querySelector('[data-kb-callout-view="tip"]');
    expect(callout).not.toBeNull();
    expect(callout?.textContent).toContain('Совет');
    expect(callout?.textContent).toContain('Полезный совет команды');

    const headings = container.querySelectorAll('h2');
    expect(headings).toHaveLength(2);
    expect(headings[0]?.id).toBe('vvedenie');
    expect(headings[1]?.id).toBe('vvedenie-2');

    // Длинный заголовок (> 64 знаков в транслите) получает в DOM ровно тот же id, что и в TOC.
    const longTitle =
      'Очень длинный заголовок раздела проектной документации по конструктивным решениям здания';
    const longMd = `## ${longTitle}\n\nТекст раздела`;
    const toc = extractMarkdownToc(longMd);
    const { container: longContainer } = render(<KbMarkdownView markdown={longMd} />);
    expect(longContainer.querySelector('h2')?.id).toBe(toc[0]?.id);
  });
});
