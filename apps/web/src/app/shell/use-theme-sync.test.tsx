// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useShellStore } from './shell-store.js';
import { useThemeSync } from './use-theme-sync.js';

/**
 * Тесты корневой синхронизации темы (`useThemeSync`, #1505):
 * - обновляет `document.documentElement.dataset.theme` и `<meta name="theme-color">`;
 * - в десктоп-оболочке подхватывает тему, выбранную на экране подключения (`getUiTheme`);
 * - при явной смене темы пользователем отправляет её в оболочку (`setUiTheme`).
 */
describe('useThemeSync (#1505)', () => {
  let meta: HTMLMetaElement;

  beforeEach(() => {
    delete document.documentElement.dataset.theme;
    delete window.nodusDesktop;
    useShellStore.setState({ theme: 'light' });
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#f4f2f0';
    document.head.appendChild(meta);
  });

  afterEach(() => {
    meta.remove();
    delete document.documentElement.dataset.theme;
    delete window.nodusDesktop;
    useShellStore.setState({ theme: 'light' });
  });

  it('синхронизирует data-theme и meta theme-color в браузере', () => {
    renderHook(() => useThemeSync());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(meta.getAttribute('content')).toBe('#f4f2f0');

    act(() => {
      useShellStore.getState().toggleTheme();
    });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(meta.getAttribute('content')).toBe('#0a0a0b');

    act(() => {
      useShellStore.getState().toggleTheme();
    });
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(meta.getAttribute('content')).toBe('#f4f2f0');
  });

  it('подхватывает тему, выбранную на экране подключения оболочки (getUiTheme)', async () => {
    const setUiTheme = vi.fn(async () => undefined);
    const getUiTheme = vi.fn(async () => 'dark');
    window.nodusDesktop = { setUiTheme, getUiTheme } as unknown as Window['nodusDesktop'];

    renderHook(() => useThemeSync());

    await waitFor(() => expect(useShellStore.getState().theme).toBe('dark'));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(meta.getAttribute('content')).toBe('#0a0a0b');
  });

  it('если оболочка ещё не знала тему — отправляет текущую тему портала', async () => {
    useShellStore.setState({ theme: 'dark' });
    const setUiTheme = vi.fn(async () => undefined);
    const getUiTheme = vi.fn(async () => null);
    window.nodusDesktop = { setUiTheme, getUiTheme } as unknown as Window['nodusDesktop'];

    renderHook(() => useThemeSync());

    await waitFor(() => expect(setUiTheme).toHaveBeenCalledWith('dark'));
    act(() => {
      useShellStore.getState().toggleTheme();
    });
    await waitFor(() => expect(setUiTheme).toHaveBeenLastCalledWith('light'));
  });

  it('двойной клик (light → dark → light) до ответа getUiTheme не откатывается на тему оболочки', async () => {
    let resolveShellTheme!: (v: string) => void;
    const setUiTheme = vi.fn(async () => undefined);
    const getUiTheme = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveShellTheme = resolve;
        }),
    );
    window.nodusDesktop = { setUiTheme, getUiTheme } as unknown as Window['nodusDesktop'];

    renderHook(() => useThemeSync());

    act(() => {
      useShellStore.getState().toggleTheme();
    });
    act(() => {
      useShellStore.getState().toggleTheme();
    });
    expect(useShellStore.getState().theme).toBe('light');

    await act(async () => {
      resolveShellTheme('dark');
      await Promise.resolve();
    });

    expect(useShellStore.getState().theme).toBe('light');
    expect(setUiTheme).toHaveBeenLastCalledWith('light');
  });
});
