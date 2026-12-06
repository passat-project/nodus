// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { SnippetText } from './snippet-text.js';

afterEach(cleanup);

/** Тест визуального контраста подсветки `<mark>` в `SnippetText` (#1264). */
describe('SnippetText — подсветка совпадений (#1264)', () => {
  it('использует bg-primary/15 и font-medium вместо bg-accent, чтобы не сливаться с выделенной строкой', () => {
    render(<SnippetText text={'окно со \u0001сметой\u0002 на раздел'} />);
    const mark = screen.getByText('сметой');
    expect(mark.tagName).toBe('MARK');
    expect(mark.className).toContain('bg-primary/15');
    expect(mark.className).toContain('font-medium');
    expect(mark.className).not.toContain('bg-accent');
  });
});
