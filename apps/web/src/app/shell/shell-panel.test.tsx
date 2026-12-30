// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SHELL_PANEL_HEIGHT } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePortalUpdateStore } from '../../features/portal-update/model/portal-update-store.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { resetDownloadsStoreForTests } from './downloads-store.js';
import { ShellPanel } from './shell-panel.js';

/**
 * Панель безрамочного окна (#1038, фаза B2): кнопки окна через мост, точка
 * обновления портала на ⟳, копирование адреса (лимит длины), коллаут под
 * панелью, окно «Приложение» с установкой обновления оболочки. Фейковый мост
 * повторяет сигнатуру bridge.rs (как download-app-button.test).
 */

const MANIFEST = {
  version: '1.0.2',
  notes: 'Первая строка выпуска.\n\nВторой абзац про панель.',
  pub_date: '2026-11-25T10:00:00.000Z',
  platforms: { 'windows-x86_64-nsis': { url: 'http://127.0.0.1:4173/desktop/setup.exe' } },
};

type UpdateState = { status: 'idle' | 'downloading' | 'available'; version: string | null };

function installShellBridge(updateState: UpdateState = { status: 'idle', version: null }) {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const windowState = { maximized: false };
  const bridge = {
    shellVersion: '1.0.0',
    platform: 'windows',
    getShellInfo: vi.fn(async () => ({ version: '1.0.0', platform: 'windows' })),
    getUpdateState: vi.fn(async () => updateState),
    applyUpdate: vi.fn(async () => undefined),
    copyText: vi.fn(async () => undefined),
    windowMinimize: vi.fn(async () => undefined),
    windowToggleMaximize: vi.fn(async () => undefined),
    windowClose: vi.fn(async () => undefined),
    windowStartDragging: vi.fn(async () => undefined),
    windowIsMaximized: vi.fn(async () => windowState.maximized),
    onEvent: vi.fn((type: string, fn: (payload: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
      return () => undefined;
    }),
  };
  window.nodusDesktop = bridge as unknown as typeof window.nodusDesktop;
  const emit = (type: string, payload: unknown) =>
    (listeners.get(type) ?? []).forEach((fn) => fn(payload));
  return { bridge, emit, windowState };
}

function stubManifest(body: unknown = MANIFEST, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client }, createElement(ShellPanel) as ReactNode),
  );
}

function resetPortalUpdate(): void {
  usePortalUpdateStore.setState({ latestVersion: null, updateAvailable: false });
}

beforeEach(() => {
  resetDownloadsStoreForTests();
  useAuthStore.setState({ status: 'authenticated' });
  delete window.nodusDesktop;
});

afterEach(() => {
  cleanup();
  resetDownloadsStoreForTests();
  useAuthStore.setState({ status: 'anonymous' });
  window.history.pushState({}, '', '/');
  delete window.nodusDesktop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetPortalUpdate();
});

describe('каркас панели', () => {
  it('высота из контракта SHELL_PANEL_HEIGHT, назад/вперёд disabled, «Загрузки» активна', () => {
    installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    const panel = screen.getByRole('button', { name: 'Назад' }).closest('[data-shell-panel]');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute('style')).toContain(`height: ${SHELL_PANEL_HEIGHT}px`);

    expect((screen.getByRole('button', { name: 'Назад' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('button', { name: 'Вперёд' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('button', { name: 'Загрузки' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(
      (screen.getByRole('button', { name: 'Обновить страницу' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Копировать адрес' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('кнопка «Загрузки» открывает поповер реестра (пусто у старой оболочки)', async () => {
    installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Загрузки' }));
    expect(await screen.findByText('Пока ничего не скачивали')).toBeTruthy();
  });

  it('без авторизации кнопка «Загрузки» скрыта (#1709)', () => {
    useAuthStore.setState({ status: 'anonymous' });
    installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    expect(screen.queryByRole('button', { name: 'Загрузки' })).toBeNull();
  });

  it('кнопка максимизации — фиксированный id для snap-плагина; клик — фолбэк в мост', () => {
    const { bridge } = installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    const { container } = renderPanel();
    const maximize = container.querySelector('#portal-window-maximize');
    expect(maximize).not.toBeNull();
    // Пока жив нативный HTMAXBUTTON-оверлей, клик съедает он; если оверлей
    // не прикрепился (страница портала) — работает onClick-фолбэк в мост
    // (#1038, правка владельца): кнопка не мертва ни в одном раскладе.
    fireEvent.click(maximize as HTMLElement);
    expect(bridge.windowToggleMaximize).toHaveBeenCalledTimes(1);
  });
});

describe('кнопки окна и drag-зона', () => {
  it('свернуть/закрыть уходят в мост; drag-зона тащит окно и разворачивает двойным кликом', () => {
    const { bridge } = installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    const { container } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Свернуть' }));
    expect(bridge.windowMinimize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть окно' }));
    expect(bridge.windowClose).toHaveBeenCalledTimes(1);

    const zone = container.querySelector('[data-shell-drag-zone]') as HTMLElement;
    expect(zone).not.toBeNull();
    // Первый клик левой кнопкой — перетаскивание окна.
    fireEvent.mouseDown(zone, { button: 0, detail: 1 });
    expect(bridge.windowStartDragging).toHaveBeenCalledTimes(1);
    // Второй клик двойного (detail 2) — разворот/восстановление, НЕ drag (#2033).
    fireEvent.mouseDown(zone, { button: 0, detail: 2 });
    expect(bridge.windowToggleMaximize).toHaveBeenCalledTimes(1);
    expect(bridge.windowStartDragging).toHaveBeenCalledTimes(1);
    // Не-левая кнопка окно не тащит и не разворачивает.
    fireEvent.mouseDown(zone, { button: 2, detail: 1 });
    fireEvent.mouseDown(zone, { button: 2, detail: 2 });
    expect(bridge.windowStartDragging).toHaveBeenCalledTimes(1);
    expect(bridge.windowToggleMaximize).toHaveBeenCalledTimes(1);
    // Отдельный dblclick больше не дублирует переключение (логика на mousedown).
    fireEvent.doubleClick(zone);
    expect(bridge.windowToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it('иконка □/❐: mount + событие фокуса окна перечитывают состояние', async () => {
    const { emit, windowState } = installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    // На mount окно не развёрнуто — «Развернуть» (□).
    expect(screen.getByRole('button', { name: 'Развернуть' })).toBeTruthy();

    // Снап развернул окно — оболочка прислала фокус, состояние перечитано.
    windowState.maximized = true;
    emit('shell-focus', { focused: true });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Восстановить' })).toBeTruthy());
  });
});

describe('копирование адреса', () => {
  it('короткий адрес уходит в мост copyText', async () => {
    const { bridge } = installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Копировать адрес' }));
    await waitFor(() => expect(bridge.copyText).toHaveBeenCalledWith(window.location.href));
  });

  it('URL длиннее лимита моста — тишина, копирования нет', async () => {
    const { bridge } = installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    window.history.pushState({}, '', `/${'a'.repeat(4200)}`);
    fireEvent.click(screen.getByRole('button', { name: 'Копировать адрес' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bridge.copyText).not.toHaveBeenCalled();
  });
});

describe('обновление портала (точка ⟳ и коллаут)', () => {
  it('зелёная точка на ⟳ и коллаут под панелью; закрытие — до конца сессии', async () => {
    installShellBridge();
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();

    const reload = screen.getByRole('button', { name: 'Обновить страницу' });
    expect(reload.querySelector('.bg-success')).toBeNull();
    expect(screen.queryByText('Вышло обновление портала — обновите страницу')).toBeNull();

    usePortalUpdateStore.setState({ updateAvailable: true, latestVersion: '99.0.0' });
    await waitFor(() => expect(reload.querySelector('.bg-success')).not.toBeNull());
    expect(screen.getByText('Вышло обновление портала — обновите страницу')).toBeTruthy();

    // Крестик закрывает плашку; точка на ⟳ остаётся.
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    await waitFor(() =>
      expect(screen.queryByText('Вышло обновление портала — обновите страницу')).toBeNull(),
    );
    expect(reload.querySelector('.bg-success')).not.toBeNull();

    // Повторный детект в той же сессии плашку не возвращает.
    usePortalUpdateStore.setState({ updateAvailable: false });
    usePortalUpdateStore.setState({ updateAvailable: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Вышло обновление портала — обновите страницу')).toBeNull();
  });
});

describe('окно «Приложение Nodus»', () => {
  it('точка на знаке при готовом обновлении; окно показывает версию, заметки и ставит обновление', async () => {
    installShellBridge({ status: 'available', version: '1.0.2' });
    vi.stubGlobal('fetch', stubManifest());
    const { container } = renderPanel();

    const appMenu = screen.getByRole('button', { name: 'Приложение' });
    await waitFor(() => expect(appMenu.querySelector('.bg-success')).not.toBeNull());

    fireEvent.click(appMenu);
    expect(await screen.findByText('Приложение Nodus')).toBeTruthy();
    // Установленная версия — из моста, целевая — рядом (#739: не «1.0.2 → 1.0.2»).
    expect(screen.getByText('1.0.0')).toBeTruthy();
    expect(screen.getByText('1.0.2')).toBeTruthy();
    // Заметки — параграфами по пустой строке.
    expect(screen.getByText('Первая строка выпуска.')).toBeTruthy();
    expect(screen.getByText('Второй абзац про панель.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Скачать и установить' }));
    await waitFor(() =>
      expect(
        (window.nodusDesktop as unknown as { applyUpdate: ReturnType<typeof vi.fn> }).applyUpdate,
      ).toHaveBeenCalledTimes(1),
    );
    expect(container.querySelector('[data-shell-panel]')).not.toBeNull();
  });

  it('без обновления — «Обновлений нет», кнопки установки нет', async () => {
    installShellBridge();
    vi.stubGlobal('fetch', stubManifest());
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Приложение' }));
    expect(await screen.findByText('Приложение Nodus')).toBeTruthy();
    expect(screen.getByText('Обновлений нет')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Скачать и установить' })).toBeNull();
  });

  it('на экране входа (status !== authenticated) скрывает вкладки, назад/вперёд, копирование адреса и загрузки (W15-09)', () => {
    installShellBridge();
    useAuthStore.setState({ status: 'anonymous' });
    vi.stubGlobal('fetch', stubManifest(null, 404));
    renderPanel();
    expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Вперёд' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Копировать адрес' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Загрузки' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Обновить страницу' })).toBeTruthy();
  });
});
