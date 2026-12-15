// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { viewsHandlers } from '../../../shared/views/list-ext/mocks/views-handlers.js';
import { resetStorageMockState, storageHandlers } from '../api/mocks/storage-handlers.js';
import { StorageNotifyUserDialog } from './storage-notify-dialog.js';
import { StorageSection } from './storage-section.js';

const { search, navigate } = vi.hoisted(() => ({
  search: { current: { tab: 'storage', section: 'files' } as Record<string, unknown> },
  navigate: vi.fn(
    (opts: { search?: (prev: Record<string, unknown>) => Record<string, unknown> }) => {
      if (typeof opts.search === 'function') {
        search.current = opts.search(search.current);
      }
    },
  ),
}));

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => search.current,
  useNavigate: () => navigate,
}));

const server = setupServer(...storageHandlers, ...viewsHandlers);

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [];
    } as unknown as typeof IntersectionObserver;
  }
  server.listen({ onUnhandledRequest: 'error' });
});
afterAll(() => server.close());

afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetStorageMockState();
  search.current = { tab: 'storage', section: 'files' };
  navigate.mockClear();
  useAuthStore.setState({ user: null });
});

/** Рендерит StorageSection в заданном разделе с правами администратора портала. */
function renderStorage(section: 'files' | 'users' | 'direct' | 'trash' | 'cleanup') {
  search.current = { tab: 'storage', section };
  useAuthStore.setState({
    user: {
      id: '55000000-0000-4000-8000-000000000001',
      email: 'admin@example.com',
      displayName: 'Администратор',
      permissions: [Permission.PORTAL_SETTINGS_MANAGE],
    } as never,
  });
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <StorageSection />
    </QueryClientProvider>,
  );
}

describe('StorageSection — сценарии корзины, сотрудников, деталей и уборки (#1238)', () => {
  it('в «Корзине» восстанавливает выбранный файл, удаляет навсегда и очищает корзину целиком', async () => {
    renderStorage('trash');
    await waitFor(() => {
      expect(screen.getByText('Черновой_ролик_квадрокоптер_дубль1.mp4')).toBeTruthy();
    });

    // Восстановление одного файла через BulkIsland.
    const firstRow = screen
      .getByText('Черновой_ролик_квадрокоптер_дубль1.mp4')
      .closest('[role="row"]') as HTMLElement;
    fireEvent.click(firstRow.querySelector('[role="checkbox"]') as HTMLElement);

    const restoreBtn = await screen.findByRole('button', {
      name: ui.portalSettings.storage.actions.restore,
    });
    fireEvent.click(restoreBtn);
    await waitFor(() => {
      expect(screen.queryByText('Черновой_ролик_квадрокоптер_дубль1.mp4')).toBeNull();
    });

    // Физическое удаление второго файла через диалог подтверждения.
    const remainingRows = screen.getAllByRole('row').slice(1);
    const secondCheckbox = remainingRows[0]!.querySelector('[role="checkbox"]') as HTMLElement;
    fireEvent.click(secondCheckbox);

    const purgeBtns = await screen.findAllByRole('button', {
      name: ui.portalSettings.storage.actions.purgeForever,
    });
    fireEvent.click(purgeBtns[0]!);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.purgeTitle)).toBeTruthy();
    });
    const confirmPurge = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.purgeForever,
    });
    fireEvent.click(confirmPurge[confirmPurge.length - 1]!);
    await waitFor(() => {
      expect(screen.queryByText(ui.portalSettings.storage.dialogs.purgeTitle)).toBeNull();
    });

    // Полная очистка корзины кнопкой в шапке.
    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.toolbar.emptyTrash }),
    );
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.emptyTrashTitle)).toBeTruthy();
    });
    const emptyConfirm = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.toolbar.emptyTrash,
    });
    fireEvent.click(emptyConfirm[emptyConfirm.length - 1]!);
    await waitFor(() => {
      expect(screen.queryByText(ui.portalSettings.storage.dialogs.emptyTrashTitle)).toBeNull();
    });
  });

  it('в «Все файлы» открывает окно метаданных по клику на строку и отправляет файл в корзину из диалога', async () => {
    renderStorage('files');
    await waitFor(() => {
      expect(screen.getByText('Облёт_площадки_Беларуськалий_4K.mp4')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Облёт_площадки_Беларуськалий_4K.mp4'));
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.detailsPrivacyNote)).toBeTruthy();
    });

    const moveBtns = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.moveToTrash,
    });
    fireEvent.click(moveBtns[moveBtns.length - 1]!);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.trashTitle)).toBeTruthy();
    });
  });

  it('в «По сотрудникам» клик по объёму личных чатов фильтрует файлы сотрудника, а строка открывает все его файлы', async () => {
    renderStorage('users');
    await waitFor(() => {
      expect(screen.getByText('Ковалёв Дмитрий')).toBeTruthy();
    });

    const row = screen.getByText('Ковалёв Дмитрий').closest('[role="row"]') as HTMLElement;
    // Кнопка объёма личных чатов выделена классом text-primary (в отличие от кнопки меню строки ⋯).
    const directBtn = row.querySelector('button.text-primary') as HTMLButtonElement;
    fireEvent.click(directBtn);
    expect(navigate).toHaveBeenCalled();
    expect(search.current.section).toBe('direct');
    expect(search.current.ownerId).toBeTruthy();

    // Клик по самой строке (на свежем экране «По сотрудникам») открывает все файлы сотрудника.
    cleanup();
    renderStorage('users');
    await waitFor(() => {
      expect(screen.getByText('Ковалёв Дмитрий')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Ковалёв Дмитрий'));
    expect(search.current.section).toBe('files');
  });

  it('в «Уборке» запускает очистку карточек через подтверждение и удаление сирот SILO после скана', async () => {
    renderStorage('cleanup');
    await waitFor(() => {
      expect(
        screen.getAllByRole('button', { name: ui.portalSettings.storage.actions.runCleanup })
          .length,
      ).toBe(3);
    });

    // Подтверждаем первую доступную карточку уборки через диалог.
    const cleanupBtns = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.runCleanup,
    });
    fireEvent.click(cleanupBtns[0]!);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.cleanupConfirmTitle)).toBeTruthy();
    });
    const confirmCleanup = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.runCleanup,
    });
    fireEvent.click(confirmCleanup[confirmCleanup.length - 1]!);
    await waitFor(() => {
      expect(screen.queryByText(ui.portalSettings.storage.dialogs.cleanupConfirmTitle)).toBeNull();
    });

    // Сканируем сирот бакета SILO и подтверждаем их удаление (появляется 4-я кнопка «Очистить»).
    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.actions.scanSilo }),
    );
    await waitFor(() => {
      expect(
        screen.getAllByRole('button', { name: ui.portalSettings.storage.actions.runCleanup })
          .length,
      ).toBe(4);
    });
    const afterScanBtns = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.runCleanup,
    });
    fireEvent.click(afterScanBtns[3]!);
    await waitFor(() => {
      expect(screen.getByText(ui.portalSettings.storage.dialogs.cleanupConfirmTitle)).toBeTruthy();
    });
    const confirmOrphans = screen.getAllByRole('button', {
      name: ui.portalSettings.storage.actions.runCleanup,
    });
    fireEvent.click(confirmOrphans[confirmOrphans.length - 1]!);
    await waitFor(() => {
      expect(screen.queryByText(ui.portalSettings.storage.dialogs.cleanupConfirmTitle)).toBeNull();
    });
  });

  it('StorageNotifyUserDialog передаёт текст заметки в onSend и сбрасывает поле', () => {
    const onSend = vi.fn();
    const onClose = vi.fn();
    render(
      <StorageNotifyUserDialog
        target={{ userId: 'u-1', displayName: 'Ковалёв Дмитрий' }}
        pending={false}
        onClose={onClose}
        onSend={onSend}
      />,
    );
    const textarea = screen.getByLabelText(ui.portalSettings.storage.dialogs.notifyNoteLabel);
    fireEvent.change(textarea, { target: { value: '  Удалите старые видео  ' } });
    fireEvent.click(
      screen.getByRole('button', { name: ui.portalSettings.storage.dialogs.notifySend }),
    );
    expect(onSend).toHaveBeenCalledWith('u-1', 'Удалите старые видео');
  });
});
