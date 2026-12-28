// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { preloadRichTextEditor, RichTextEditorFallback } from './rich-text-editor.js';

afterEach(cleanup);

describe('RichTextEditorFallback (#1978)', () => {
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
});
