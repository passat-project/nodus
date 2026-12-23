// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../../shared/auth-store.js';
import { bindDesktopShellEvents } from '../../shared/desktop/desktop-bridge.js';
import { resetSessionState } from '../../shared/session-reset.js';
import { DownloadsPanelHost, DownloadsPopoverButton } from './downloads-popover.js';
import {
  DOWNLOAD_TOAST_HIDE_MS,
  resetDownloadsStoreForTests,
  useDownloadsStore,
} from './downloads-store.js';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

/**
 * Единая веб-панель «Загрузки» (Вариант 3, #1038, #1358):
 * - полный список по клику на `↓`: группы по дням, цветная плашка формата,
 *   клик по строке открывает файл, справа иконка папки «Показать в папке»,
 *   кнопка «Очистить», видимый скролл;
 * - компактный автопоказ на `download-started` → `download-progress` →
 *   `download-finished`, автоскрытие через 2 с с паузой на hover и переход
 *   «Все загрузки» в том же окне;
 * - стыковка `DownloadsPanelHost` по правому верхнему углу рамы (`top-2 right-0 rounded-2xl`).
 */

const OK = {
  id: '00000000-0000-4000-8000-0000000000d1',
  fileName: 'смета.pdf',
  success: true,
  finishedAtMs: Date.now(),
  sizeBytes: 151_552,
};
const FAILED = {
  id: '00000000-0000-4000-8000-0000000000d2',
  fileName: 'чертёж.dwg',
  success: false,
  finishedAtMs: Date.now() - 86_400_000,
};

function manyEntries(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    ...OK,
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    fileName: `файл-${i}.pdf`,
  }));
}

function installBridge(list: unknown) {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const bridge = {
    shellVersion: '1.0.0',
    platform: 'windows',
    downloadsList: vi.fn(async () => list),
    downloadReveal: vi.fn(async () => undefined),
    downloadOpen: vi.fn(async () => undefined),
    downloadsClear: vi.fn(async () => undefined),
    clearSessionUi: vi.fn(async () => undefined),
    shellReady: vi.fn(async () => undefined),
    onEvent: vi.fn((type: string, fn: (payload: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
      return () => {
        const cur = listeners.get(type) ?? [];
        listeners.set(
          type,
          cur.filter((f) => f !== fn),
        );
      };
    }),
  };
  window.nodusDesktop = bridge as unknown as typeof window.nodusDesktop;
  const emit = (type: string, payload: unknown) =>
    (listeners.get(type) ?? []).forEach((fn) => fn(payload));
  return { bridge, emit };
}

function renderStandalone() {
  return render(createElement(DownloadsPopoverButton) as ReactNode);
}

async function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'Загрузки' }));
  await waitFor(() => expect(document.querySelector('[data-downloads-panel]')).not.toBeNull());
}

beforeEach(() => {
  resetDownloadsStoreForTests();
  useAuthStore.setState({ status: 'authenticated' });
  delete window.nodusDesktop;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  resetDownloadsStoreForTests();
  useAuthStore.setState({ status: 'anonymous' });
  delete window.nodusDesktop;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('при сбросе сессии очищает историю и скрывает кнопку на экране входа (#1709)', async () => {
  const { bridge } = installBridge([OK]);
  renderStandalone();
  await openList();
  expect(useDownloadsStore.getState().entries).toHaveLength(1);

  act(() => {
    resetSessionState('00000000-0000-4000-8000-000000000001');
    useAuthStore.setState({ status: 'anonymous' });
  });

  expect(useDownloadsStore.getState().entries).toHaveLength(0);
  expect(useDownloadsStore.getState().panelMode).toBe('closed');
  expect(bridge.downloadsClear).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Загрузки' })).toBeNull();
});

describe('единая панель «Загрузки» — список (#1358)', () => {
  it('группы по дням, размер файла, клик по строке открывает файл, иконка папки показывает в проводнике', async () => {
    const { bridge } = installBridge([OK, FAILED]);
    renderStandalone();
    await openList();

    expect(screen.getByText('Сегодня')).toBeTruthy();
    expect(screen.getByText('Вчера')).toBeTruthy();
    expect(screen.getByTitle('смета.pdf')).toBeTruthy();
    expect(screen.getByText('148 КБ')).toBeTruthy();
    expect(screen.getByText('pdf')).toBeTruthy();
    expect(screen.getByText('Не удалось скачать')).toBeTruthy();

    fireEvent.click(screen.getByTitle('смета.pdf'));
    await waitFor(() => expect(bridge.downloadOpen).toHaveBeenCalledWith(OK.id));

    fireEvent.click(screen.getByRole('button', { name: 'Показать в папке' }));
    await waitFor(() => expect(bridge.downloadReveal).toHaveBeenCalledWith(OK.id));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('старая оболочка без clearSessionUi передаёт entry.path в downloadOpen/downloadReveal', async () => {
    const legacy = { ...OK, path: 'C:\\Users\\k\\Downloads\\смета.pdf' };
    const { bridge } = installBridge([legacy]);
    delete (window.nodusDesktop as unknown as Record<string, unknown>).clearSessionUi;
    renderStandalone();
    await openList();

    fireEvent.click(screen.getByTitle('смета.pdf'));
    await waitFor(() => expect(bridge.downloadOpen).toHaveBeenCalledWith(legacy.path));

    fireEvent.click(screen.getByRole('button', { name: 'Показать в папке' }));
    await waitFor(() => expect(bridge.downloadReveal).toHaveBeenCalledWith(legacy.path));
  });

  it('заблокированный формат (.exe) и пропавший файл показывают понятные тосты', async () => {
    const { bridge } = installBridge([OK]);
    bridge.downloadOpen.mockRejectedValueOnce('reveal_only');
    bridge.downloadReveal.mockRejectedValueOnce(new Error('gone'));
    renderStandalone();
    await openList();

    fireEvent.click(screen.getByTitle('смета.pdf'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(ui.desktop.downloadsOpenBlocked));

    fireEvent.click(screen.getByRole('button', { name: 'Показать в папке' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(ui.desktop.downloadsRevealFailed));
  });

  it('кнопка «Очистить» очищает историю, а при отказе моста откатывает список (I4)', async () => {
    const { bridge } = installBridge([OK]);
    bridge.downloadsClear.mockRejectedValueOnce(new Error('io error'));
    renderStandalone();
    await openList();

    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    await waitFor(() => expect(bridge.downloadsClear).toHaveBeenCalledTimes(1));
    // После отказа моста запись возвращается на место.
    await waitFor(() => expect(screen.getByTitle('смета.pdf')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    await waitFor(() => expect(screen.getByText('Пока ничего не скачивали')).toBeTruthy());
  });

  it('Escape закрывает панель и останавливает всплытие (не закрывает карточку под ней)', async () => {
    installBridge([OK]);
    const underlyingEscape = vi.fn();
    window.addEventListener('keydown', underlyingEscape);
    try {
      renderStandalone();
      await openList();
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(document.querySelector('[data-downloads-panel]')).toBeNull());
      expect(underlyingEscape).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', underlyingEscape);
    }
  });

  it('длинный список — видимый скролл без data-no-scrollbar', async () => {
    installBridge(manyEntries(8));
    renderStandalone();
    await openList();

    expect(screen.getByTitle('файл-7.pdf')).toBeTruthy();
    const scroll = document.querySelector('[data-downloads-scroll]');
    expect(scroll).not.toBeNull();
    expect(scroll!.className).toContain('overflow-y-auto');
    expect(scroll!.hasAttribute('data-no-scrollbar')).toBe(false);
  });

  it('DownloadsPanelHost пристыковывает панель ровно по углу рамы (top-2 right-0 rounded-2xl)', async () => {
    installBridge([OK]);
    render(
      createElement(
        'div',
        null,
        createElement(DownloadsPopoverButton),
        createElement(DownloadsPanelHost),
      ) as ReactNode,
    );
    await openList();

    const panels = document.querySelectorAll('[data-downloads-panel]');
    expect(panels).toHaveLength(1);
    const cls = panels[0]!.className;
    expect(cls).toContain('absolute');
    expect(cls).toContain('top-2');
    expect(cls).toContain('right-0');
    expect(cls).toContain('rounded-2xl');
  });
});

describe('единая панель «Загрузки» — автопоказ при скачивании (#1358)', () => {
  it('старт → прогресс → финиш: раскрывается в том же окне, hover держит паузу, затем автоскрывается', async () => {
    const { emit } = installBridge([]);
    const unbind = bindDesktopShellEvents({
      onPopupReply: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenLetter: vi.fn(),
      onOpenUrl: vi.fn(),
    });
    renderStandalone();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Загрузки' })).toBeTruthy());

    vi.useFakeTimers();

    act(() => emit('download-started', { id: OK.id, fileName: OK.fileName }));
    const panel = document.querySelector('[data-downloads-panel]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.getAttribute('data-downloads-mode')).toBe('toast');
    expect(screen.getByText('Скачивание файла')).toBeTruthy();

    act(() => emit('download-progress', { id: OK.id, percent: 64 }));
    // Та же самая DOM-нода панели — без перемонтирования и мерцания.
    expect(document.querySelector('[data-downloads-panel]')).toBe(panel);
    expect(screen.getByText('64')).toBeTruthy();

    act(() => emit('download-finished', OK));
    expect(screen.getByText('Файл скачан')).toBeTruthy();

    // Навели курсор — таймер автоскрытия на паузе.
    fireEvent.mouseEnter(panel);
    act(() => {
      vi.advanceTimersByTime(DOWNLOAD_TOAST_HIDE_MS + 500);
    });
    expect(document.querySelector('[data-downloads-panel]')).not.toBeNull();

    // Увели курсор — через 2 с панель сама закрывается.
    fireEvent.mouseLeave(panel);
    act(() => {
      vi.advanceTimersByTime(DOWNLOAD_TOAST_HIDE_MS);
    });
    expect(document.querySelector('[data-downloads-panel]')).toBeNull();

    unbind();
  });

  it('кнопка «Все загрузки» в уведомлении переключает то же окно в полный список', async () => {
    const { emit } = installBridge([FAILED]);
    const unbind = bindDesktopShellEvents({
      onPopupReply: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenLetter: vi.fn(),
      onOpenUrl: vi.fn(),
    });
    renderStandalone();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Загрузки' })).toBeTruthy());

    act(() => emit('download-finished', OK));
    expect(screen.getByText('Файл скачан')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Все загрузки' }));
    const panel = document.querySelector('[data-downloads-panel]') as HTMLElement;
    expect(panel.getAttribute('data-downloads-mode')).toBe('list');
    expect(screen.getByText('Не удалось скачать')).toBeTruthy();

    unbind();
  });
});
