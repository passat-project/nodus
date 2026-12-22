// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useAuthStore } from '../../shared/auth-store.js';
import { useChatPrefs } from '../../shared/chat/chat-prefs.js';
import { resetSessionState } from '../../shared/session-reset.js';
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
    delete document.documentElement.dataset.backdrop;
    delete document.documentElement.dataset.backdropKind;
    document.documentElement.style.removeProperty('--portal-backdrop-image');
    document.documentElement.style.removeProperty('--portal-backdrop-bg');
    delete window.nodusDesktop;
    useShellStore.setState({ theme: 'light', backdrop: 'default' });
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#f4f2f0';
    document.head.appendChild(meta);
  });

  afterEach(() => {
    meta.remove();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.backdrop;
    delete document.documentElement.dataset.backdropKind;
    document.documentElement.style.removeProperty('--portal-backdrop-image');
    document.documentElement.style.removeProperty('--portal-backdrop-bg');
    delete window.nodusDesktop;
    useShellStore.setState({ theme: 'light', backdrop: 'default' });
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

  it('синхронизирует персональный фон периметра (photo / color / default) и пересчитывает градиент при смене темы (#1566)', () => {
    renderHook(() => useThemeSync());
    const root = document.documentElement;
    expect(root.dataset.backdrop).toBeUndefined();

    act(() => {
      useShellStore.getState().setBackdrop('white-dunes');
    });
    expect(root.dataset.backdrop).toBe('white-dunes');
    expect(root.dataset.backdropKind).toBe('photo');
    expect(root.style.getPropertyValue('--portal-backdrop-image')).toBe(
      "url('/themes/white-dunes.webp')",
    );
    expect(root.style.getPropertyValue('--portal-backdrop-bg')).toBe('');

    act(() => {
      useShellStore.getState().setBackdrop('soft-indigo');
    });
    expect(root.dataset.backdropKind).toBe('color');
    const lightBg = root.style.getPropertyValue('--portal-backdrop-bg');
    expect(lightBg).toContain('#e7eaf6');
    expect(root.style.getPropertyValue('--portal-backdrop-image')).toBe('');

    act(() => {
      useShellStore.getState().setTheme('dark');
    });
    const darkBg = root.style.getPropertyValue('--portal-backdrop-bg');
    expect(darkBg).not.toBe(lightBg);
    expect(darkBg).toContain('#0c1020');

    act(() => {
      useShellStore.getState().setBackdrop('default');
    });
    expect(root.dataset.backdrop).toBeUndefined();
    expect(root.dataset.backdropKind).toBeUndefined();
    expect(root.style.getPropertyValue('--portal-backdrop-bg')).toBe('');
  });

  it('синхронизирует персональный фото-фон мессенджера и очищает атрибуты на default (#1652)', () => {
    renderHook(() => useThemeSync());
    const root = document.documentElement;
    expect(root.dataset.chatWpKind).toBeUndefined();

    act(() => {
      useChatPrefs.getState().setWallpaper('alpine-meadow');
    });
    expect(root.dataset.chatWpKind).toBe('photo');
    expect(root.style.getPropertyValue('--chat-wp-photo')).toBe(
      'url("/themes/alpine-meadow.webp")',
    );

    act(() => {
      useChatPrefs.getState().setWallpaper('default');
    });
    expect(root.dataset.chatWpKind).toBeUndefined();
    expect(root.style.getPropertyValue('--chat-wp-photo')).toBe('');
  });

  it('снимает data-chat-wp-kind и --chat-wp-photo с <html> при resetSessionState (W14-13)', () => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: 'u-theme-1', email: 'u@nodus.by', displayName: 'Сотрудник', permissions: [] },
    });
    renderHook(() => useThemeSync());
    const root = document.documentElement;

    act(() => {
      useChatPrefs.getState().setCustomPhoto('data:image/webp;base64,VVNFUkFQaG90bw==');
    });
    expect(root.dataset.chatWpKind).toBe('photo');
    expect(root.style.getPropertyValue('--chat-wp-photo')).toContain('VVNFUkFQaG90bw==');

    act(() => {
      useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
      resetSessionState('u-theme-1');
    });
    expect(root.dataset.chatWpKind).toBeUndefined();
    expect(root.style.getPropertyValue('--chat-wp-photo')).toBe('');
  });
});
