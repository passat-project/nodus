// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import { useOfficeSessionTheme } from './use-office-session-theme.js';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('useOfficeSessionTheme (#1652)', () => {
  it('в режиме view следует за data-theme, а в режиме edit замораживает тему до выхода из edit', async () => {
    const { result, rerender } = renderHook(
      ({ mode }: { mode: 'view' | 'edit' }) => useOfficeSessionTheme(mode),
      { initialProps: { mode: 'view' } },
    );
    expect(result.current).toBe('light');

    // В режиме просмотра переключение темы применяется сразу.
    await act(async () => {
      document.documentElement.dataset.theme = 'dark';
      await Promise.resolve();
    });
    expect(result.current).toBe('dark');

    // Входим в редактирование (тема 'dark' фиксируется).
    rerender({ mode: 'edit' });
    expect(result.current).toBe('dark');

    // Переключаем портал обратно в светлую во время редактирования — тема сессии не меняется.
    await act(async () => {
      delete document.documentElement.dataset.theme;
      await Promise.resolve();
    });
    expect(result.current).toBe('dark');

    // После выхода обратно в просмотр тема синхронизируется с актуальной светлой.
    rerender({ mode: 'view' });
    expect(result.current).toBe('light');
  });
});
