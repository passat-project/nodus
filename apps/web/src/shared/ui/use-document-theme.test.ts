// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useDocumentTheme } from './use-document-theme.js';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('useDocumentTheme (#1652)', () => {
  it('читает текущую тему и реагирует на смену data-theme на html', async () => {
    const { result } = renderHook(() => useDocumentTheme());
    expect(result.current).toBe('light');

    await act(async () => {
      document.documentElement.dataset.theme = 'dark';
      await Promise.resolve();
    });
    expect(result.current).toBe('dark');

    await act(async () => {
      delete document.documentElement.dataset.theme;
      await Promise.resolve();
    });
    expect(result.current).toBe('light');
  });
});
