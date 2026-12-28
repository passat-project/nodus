// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { preloadRichTextEditor, RichTextEditorFallback } from './rich-text-editor.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Минимальный ErrorBoundary для проверки проброса ошибки загрузки чанка редактора. */
class TestBoundary extends Component<
  { children: ReactNode; onError?: (err: unknown) => void },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error) {
    this.props.onError?.(error);
  }
  override render() {
    if (this.state.error) return <div data-testid="chunk-error">{this.state.error.message}</div>;
    return this.props.children;
  }
}

describe('RichTextEditorFallback и устойчивость загрузки чанка (#1978)', () => {
  it('повторяет геометрию тулбара, область ввода, плейсхолдер и footer без прыжка высоты', () => {
    const { container } = render(
      <RichTextEditorFallback
        value=""
        placeholder="Опишите задачу"
        minHeightClass="min-h-24"
        footer={<div data-testid="rt-footer">Файлы</div>}
      />,
    );
    const root = container.querySelector('[data-slot="rich-text-fallback"]');
    expect(root).toBeTruthy();
    expect(root?.querySelector('.h-7')).toBeTruthy();
    expect(screen.getByText('Опишите задачу')).toBeTruthy();
    expect(screen.getByTestId('rt-footer')).toBeTruthy();
  });

  it('при непустом значении показывает текст вместо плейсхолдера и поддерживает preload', async () => {
    render(<RichTextEditorFallback value="Готовый текст" placeholder="Опишите задачу" />);
    expect(screen.getByText('Готовый текст')).toBeTruthy();
    expect(screen.queryByText('Опишите задачу')).toBeNull();
    await expect(preloadRichTextEditor()).resolves.toBeUndefined();
  });

  it('при отказе загрузки чанка делает 1 попытку, пробрасывает ошибку в ErrorBoundary и восстанавливается при повторном монтировании', async () => {
    vi.resetModules();
    let shouldFail = true;
    let loadCount = 0;
    vi.doMock('./rich-text-editor-impl.js', () => {
      loadCount += 1;
      if (shouldFail) throw new Error('chunk 404');
      return {
        RichTextEditorImpl: ({ value }: { value: string }) => (
          <div data-testid="mock-rt-impl">{value}</div>
        ),
      };
    });
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const mod = await import('./rich-text-editor.js');
      // 1. Фоновый preload при ошибке не роняет процесс (глотает reject и сбрасывает pending).
      await expect(mod.preloadRichTextEditor()).resolves.toBeUndefined();
      expect(loadCount).toBe(1);

      // 2. Рендер при сбое: ровно 1 попытка загрузки и проброс ошибки в ErrorBoundary (без цикла).
      const onError = vi.fn();
      const first = render(
        <TestBoundary onError={onError}>
          <mod.RichTextEditor value="Текст" onChange={vi.fn()} />
        </TestBoundary>,
      );
      expect(await screen.findByTestId('chunk-error')).toBeTruthy();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(loadCount).toBe(2);
      first.unmount();

      // 3. Восстановление при повторном монтировании после возврата сети.
      shouldFail = false;
      render(
        <TestBoundary>
          <mod.RichTextEditor value="Восстановлено" onChange={vi.fn()} />
        </TestBoundary>,
      );
      expect(await screen.findByTestId('mock-rt-impl')).toBeTruthy();
      expect(screen.getByTestId('mock-rt-impl').textContent).toBe('Восстановлено');
      expect(loadCount).toBe(3);
    } finally {
      consoleErr.mockRestore();
      vi.doUnmock('./rich-text-editor-impl.js');
    }
  });
});
