// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { TextViewer } from './text-viewer.js';

/** Обёртка с изолированным QueryClient для тестов TextViewer. */
function renderViewer(props: { url: string; name: string; size: number }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TextViewer {...props} />
    </QueryClientProvider>,
  );
}

describe('TextViewer — просмотр Markdown-документов (#720)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('открывает .md файл в режиме «Документ» и переключает на «Исходник»', async () => {
    const md = '## Заголовок\n\n**Жирный** и ++подчёркнутый++';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(md, {
        status: 200,
        headers: { 'content-type': 'text/markdown; charset=utf-8' },
      }),
    );

    renderViewer({ url: '/api/v1/files/md-1', name: 'spec.md', size: md.length });

    // По умолчанию рендерится отформатированный документ через RichTextView.
    const heading = await screen.findByRole('heading', { name: 'Заголовок' });
    expect(heading).toBeTruthy();
    expect(screen.getByText('Жирный').tagName).toBe('STRONG');
    expect(screen.getByText('подчёркнутый').tagName).toBe('U');

    // Переключение на «Исходник» показывает исходный Markdown в <pre>.
    fireEvent.click(screen.getByRole('button', { name: ui.richText.mdViewSource }));
    expect(screen.getByText(/## Заголовок/)).toBeTruthy();

    // Возврат обратно в режим «Документ».
    fireEvent.click(screen.getByRole('button', { name: ui.richText.mdViewDocument }));
    expect(screen.getByRole('heading', { name: 'Заголовок' })).toBeTruthy();
  });

  it('обычный .txt файл открывается без переключателя режимов Markdown', async () => {
    const text = 'Простой лог без форматирования';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(text, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    );

    renderViewer({ url: '/api/v1/files/txt-1', name: 'build.txt', size: text.length });

    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.richText.mdViewSource })).toBeNull();
  });
});
