// @vitest-environment jsdom
import type { DownloadEntry } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSessionState } from '../../shared/session-reset.js';
import {
  ensureDownloadsInitialized,
  resetDownloadsStoreForTests,
  useDownloadsStore,
} from './downloads-store.js';

/** Фикстура записи реестра загрузок из предыдущей пользовательской сессии. */
const OLD_ENTRY: DownloadEntry = {
  id: '00000000-0000-4000-8000-0000000000a1',
  fileName: 'смета-сессия-1.pdf',
  path: 'C:\\Users\\k\\Downloads\\смета-сессия-1.pdf',
  success: true,
  finishedAtMs: 1_700_000_000_000,
  sizeBytes: 1024,
};

/** Фикстура записи реестра загрузок новой сессии. */
const NEW_ENTRY: DownloadEntry = {
  id: '00000000-0000-4000-8000-0000000000b2',
  fileName: 'отчёт-сессия-2.pdf',
  path: 'C:\\Users\\k\\Downloads\\отчёт-сессия-2.pdf',
  success: true,
  finishedAtMs: 1_700_000_100_000,
  sizeBytes: 2048,
};

/** Устанавливает минимальный мост `window.nodusDesktop` с управляемыми заглушками загрузок. */
function installDownloadsBridge(overrides: {
  downloadsList?: () => Promise<unknown>;
  downloadsClear?: () => Promise<void>;
}) {
  window.nodusDesktop = {
    shellVersion: '1.0.0',
    platform: 'windows',
    showPopup: vi.fn(async () => undefined),
    logPopupDecision: vi.fn(async () => undefined),
    setUnreadBadge: vi.fn(async () => undefined),
    flashTaskbar: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => undefined),
    dismissPopups: vi.fn(async () => undefined),
    setUiTheme: vi.fn(async () => undefined),
    getShellInfo: vi.fn(async () => ({ version: '1.0.0', platform: 'windows' })),
    getUpdateState: vi.fn(async () => ({ status: 'idle' })),
    applyUpdate: vi.fn(async () => undefined),
    shellReady: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
    downloadsList: overrides.downloadsList ?? vi.fn(async () => []),
    downloadsClear: overrides.downloadsClear ?? vi.fn(async () => undefined),
  };
}

/** Сбрасывает все отложенные микротаски после завершения асинхронных колбэков моста. */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('useDownloadsStore — защита от гонок при смене сессии (#1709)', () => {
  beforeEach(() => {
    resetDownloadsStoreForTests();
    delete window.nodusDesktop;
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetDownloadsStoreForTests();
    delete window.nodusDesktop;
    vi.restoreAllMocks();
  });

  it('отбрасывает запоздалый ответ desktopDownloadsList(), если во время ожидания вызван resetSessionState()', async () => {
    let resolveList: ((value: DownloadEntry[]) => void) | undefined;
    const downloadsList = vi.fn(
      () =>
        new Promise<DownloadEntry[]>((resolve) => {
          resolveList = resolve;
        }),
    );
    installDownloadsBridge({ downloadsList });

    ensureDownloadsInitialized();
    expect(downloadsList).toHaveBeenCalledTimes(1);

    // Смена/сброс сессии до прихода ответа IPC от предыдущего аккаунта.
    resetSessionState();

    // Запоздалый список старой сессии не должен попадать в стор.
    resolveList?.([OLD_ENTRY]);
    await flushMicrotasks();

    const state = useDownloadsStore.getState();
    expect(state.entries).toEqual([]);
    expect(state.ready).toBe(false);
  });

  it('не восстанавливает записи старой сессии при отказе desktopDownloadsClear(), если во время ожидания вызван resetSessionState()', async () => {
    let rejectFirst: ((reason?: unknown) => void) | undefined;
    const downloadsClear = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValue(undefined);
    installDownloadsBridge({ downloadsClear });

    useDownloadsStore.setState({ entries: [OLD_ENTRY], ready: true });

    // Запускаем оптимистичную очистку, пока IPC-команда ещё выполняется.
    const clearPromise = useDownloadsStore.getState().clearHistory();
    expect(useDownloadsStore.getState().entries).toEqual([]);
    expect(downloadsClear).toHaveBeenCalledTimes(1);

    // Сброс сессии и появление данных нового аккаунта до отказа старой команды очистки.
    resetSessionState();
    useDownloadsStore.setState({ entries: [NEW_ENTRY], ready: true });

    // Отказ моста (desktopDownloadsClear -> false) не должен откатывать записи старой сессии.
    rejectFirst?.(new Error('ipc failed'));
    await clearPromise;

    expect(useDownloadsStore.getState().entries).toEqual([NEW_ENTRY]);
  });
});
