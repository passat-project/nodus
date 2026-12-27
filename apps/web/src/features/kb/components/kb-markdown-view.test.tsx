// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractMarkdownToc, KB_FILE_TOKEN_PREFIX } from '@nodus/contracts';

import { KbMarkdownView } from './kb-markdown-view.js';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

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

  it('прокручивает к заголовку по window.location.hash после рендера и не падает на битом hash (#1253)', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    const scrollIntoView = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    const originalScrollTo = window.scrollTo;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    window.scrollTo = vi.fn();
    try {
      window.history.replaceState(null, '', '#vvedenie');
      render(<KbMarkdownView markdown={'## Введение\n\nТекст главы'} />);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });

      scrollIntoView.mockClear();
      window.history.replaceState(null, '', '#%E0%A4%A');
      render(<KbMarkdownView markdown={'## Введение\n\nТекст'} />);
      expect(scrollIntoView).not.toHaveBeenCalled();

      // followUrlHash=false (embedded БЗ в слайдере проекта) не реагирует на #hash основной страницы (#1264).
      scrollIntoView.mockClear();
      window.history.replaceState(null, '', '#vvedenie');
      render(<KbMarkdownView markdown={'## Введение\n\nТекст'} followUrlHash={false} />);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
      window.scrollTo = originalScrollTo;
      rafSpy.mockRestore();
    }
  });

  it('useKbHashScroll с реальным TanStack Router: повторный скролл на тот же #hash, без скролла на фоновом рефече и без залипания хэша (#1264)', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    const scrollIntoView = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    const originalScrollTo = window.scrollTo;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    window.scrollTo = vi.fn();
    try {
      const rootRoute = createRootRoute();
      const pageRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: '/company/kb/pages/$pageId',
        component: function TestKbPage() {
          const [suffix, setSuffix] = useState('v1');
          return (
            <div>
              <button type="button" onClick={() => setSuffix('v2')}>
                refetch
              </button>
              <KbMarkdownView markdown={`## Введение\n\nТекст ${suffix}`} />
            </div>
          );
        },
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([pageRoute]),
        history: createMemoryHistory({
          initialEntries: ['/company/kb/pages/page-1#vvedenie'],
        }),
      });
      // Отделяем вызовы нашего `useKbHashScroll` ({ behavior: 'smooth', block: 'start' })
      // от встроенного `scrollIntoView(true)` в TanStack Router scroll-restoration.
      const smoothCalls = () =>
        scrollIntoView.mock.calls.filter(
          ([arg]) => typeof arg === 'object' && arg !== null && arg.behavior === 'smooth',
        );

      render(<RouterProvider router={router as never} />);
      await waitFor(() => expect(smoothCalls()).toHaveLength(1));
      expect(smoothCalls()[0]?.[0]).toEqual({ behavior: 'smooth', block: 'start' });

      // Фоновый рефеч обновляет markdown без новой навигации — скролл не повторяется.
      fireEvent.click(screen.getByRole('button', { name: 'refetch' }));
      expect(screen.getByText('Текст v2')).toBeTruthy();
      expect(smoothCalls()).toHaveLength(1);

      // Открытие карточки в стеке (`?cards=...`) меняет только search — скролл не повторяется.
      await act(async () => {
        await router.navigate({
          to: '/company/kb/pages/$pageId',
          params: { pageId: 'page-1' },
          search: { cards: 'task:1' } as never,
          hash: 'vvedenie',
        });
      });
      expect(smoothCalls()).toHaveLength(1);

      // Повторный переход из Ctrl+K на ту же страницу с тем же #vvedenie прокручивает снова.
      await act(async () => {
        await router.navigate({
          to: '/company/kb/pages/$pageId',
          params: { pageId: 'page-1' },
          search: { cards: 'task:1' } as never,
          hash: 'vvedenie',
        });
      });
      await waitFor(() => expect(smoothCalls()).toHaveLength(2));

      // Переход на другую страницу БЕЗ #hash не переиспользует старый якорь и не скроллит.
      scrollIntoView.mockClear();
      await act(async () => {
        await router.navigate({
          to: '/company/kb/pages/$pageId',
          params: { pageId: 'page-2' },
        });
      });
      expect(smoothCalls()).toHaveLength(0);
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
      window.scrollTo = originalScrollTo;
      rafSpy.mockRestore();
    }
  });

  it('оставляет ведущий «+ » видимым текстом, а «- » и «# » штатной разметкой БЗ (#1790)', () => {
    const md = ['+ Плюс', '', '\\+ Экранированный плюс', '', '- Минус', '', '# Глава'].join('\n');
    const { container } = render(<KbMarkdownView markdown={md} />);

    expect(container.querySelector('h1')?.textContent).toBe('Глава');
    expect(container.querySelectorAll('ul li')).toHaveLength(1);
    expect(container.querySelector('ul li')?.textContent).toBe('Минус');
    expect(container.textContent).toContain('+ Плюс');
    expect(container.textContent).toContain('+ Экранированный плюс');
    expect(container.textContent).not.toContain('\\+');
  });

  it('рендерит <br> в многострочных ячейках GFM-таблиц и синхронизирует id заголовков с TOC (#1917)', () => {
    const md = [
      '## Вопросы &amp; ответы',
      '',
      '| Статья | Сумма |',
      '| --- | --- |',
      '| Пункт 1 | 100<br>200 |',
      '',
      '## {c:red}Важный раздел{/c}',
      '',
      'Текст раздела',
    ].join('\n');
    const toc = extractMarkdownToc(md);
    expect(toc).toEqual([
      { id: 'voprosy-otvety', level: 2, title: 'Вопросы & ответы' },
      { id: 'vazhnyy-razdel', level: 2, title: 'Важный раздел' },
    ]);

    const { container } = render(
      <StrictMode>
        <KbMarkdownView markdown={md} />
      </StrictMode>,
    );
    const headings = Array.from(container.querySelectorAll('h2'));
    expect(headings.map((h) => h.id)).toEqual(toc.map((item) => item.id));
    const valueCell = container.querySelectorAll('td')[1];
    expect(valueCell?.querySelectorAll('br')).toHaveLength(1);
    expect(valueCell?.innerHTML).toMatch(/100<br>\s*200/);
  });
});
