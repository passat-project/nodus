// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bindDesktopShellEvents,
  desktopDownloadOpen,
  desktopDownloadReveal,
  desktopDownloadsClear,
  desktopDownloadsList,
  registerDownloadProgressListener,
  registerDownloadStartedListener,
  registerDownloadsListener,
} from './desktop-bridge.js';

/**
 * Команды реестра загрузок и живые события старта/прогресса/финиша (#1038, #1358):
 * zod-фильтр на границе, отказ вне оболочки и у старой оболочки, фан-аут
 * валидных событий слушателям единой панели «Загрузки».
 */

const DOWNLOAD_ID = '00000000-0000-4000-8000-0000000000d1';
const DOWNLOAD_PATH = 'C:\\Users\\k\\Downloads\\смета.pdf';
const DOWNLOAD_ENTRY = {
  id: DOWNLOAD_ID,
  fileName: 'смета.pdf',
  path: DOWNLOAD_PATH,
  success: true,
  finishedAtMs: 1_700_000_000_000,
  sizeBytes: 151_552,
};

function installBridge() {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const bridge = {
    shellVersion: '1.0.0',
    platform: 'windows',
    downloadsList: vi.fn(async () => [DOWNLOAD_ENTRY]),
    downloadReveal: vi.fn(async () => undefined),
    downloadOpen: vi.fn(async () => undefined),
    downloadsClear: vi.fn(async () => undefined),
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

beforeEach(() => {
  delete window.nodusDesktop;
});

afterEach(() => {
  delete window.nodusDesktop;
});

describe('команды реестра (#1038, #1358)', () => {
  it('браузер и старая оболочка без команд: список — null, действия — false/unavailable', async () => {
    expect(await desktopDownloadsList()).toBeNull();
    expect(await desktopDownloadReveal(DOWNLOAD_PATH)).toBe(false);
    expect(await desktopDownloadOpen(DOWNLOAD_PATH)).toEqual({ status: 'unavailable' });
    expect(await desktopDownloadsClear()).toBe(false);

    installBridge();
    const bridge = window.nodusDesktop as unknown as Record<string, unknown>;
    delete bridge.downloadsList;
    delete bridge.downloadReveal;
    delete bridge.downloadOpen;
    delete bridge.downloadsClear;
    expect(await desktopDownloadsList()).toBeNull();
    expect(await desktopDownloadReveal(DOWNLOAD_PATH)).toBe(false);
    expect(await desktopDownloadOpen(DOWNLOAD_PATH)).toEqual({ status: 'unavailable' });
    expect(await desktopDownloadsClear()).toBe(false);
  });

  it('список парсится контрактом; кривой payload и сбой моста — null', async () => {
    const { bridge } = installBridge();
    expect(await desktopDownloadsList()).toEqual([DOWNLOAD_ENTRY]);

    bridge.downloadsList.mockResolvedValue([{ ...DOWNLOAD_ENTRY, fileName: '' }]);
    expect(await desktopDownloadsList()).toBeNull();

    bridge.downloadsList.mockRejectedValue(new Error('bridge gone'));
    expect(await desktopDownloadsList()).toBeNull();
  });

  it('reveal/open/clear: успех, reveal_only и отказ Rust', async () => {
    const { bridge } = installBridge();
    expect(await desktopDownloadReveal(DOWNLOAD_PATH)).toBe(true);
    expect(bridge.downloadReveal).toHaveBeenCalledWith(DOWNLOAD_PATH);

    bridge.downloadReveal.mockRejectedValue('not_found');
    expect(await desktopDownloadReveal(DOWNLOAD_PATH)).toBe(false);

    expect(await desktopDownloadOpen(DOWNLOAD_PATH)).toEqual({ status: 'done' });
    expect(bridge.downloadOpen).toHaveBeenCalledWith(DOWNLOAD_PATH);

    bridge.downloadOpen.mockRejectedValueOnce('reveal_only');
    expect(await desktopDownloadOpen(DOWNLOAD_PATH)).toEqual({ status: 'reveal_only' });

    bridge.downloadOpen.mockRejectedValueOnce('open_failed');
    expect(await desktopDownloadOpen(DOWNLOAD_PATH)).toEqual({ status: 'error' });

    expect(await desktopDownloadsClear()).toBe(true);
    expect(bridge.downloadsClear).toHaveBeenCalledTimes(1);
  });
});

describe('живые события загрузок (#1038, #1358)', () => {
  it('download-started, download-progress и download-finished фильтруются zod и идут подписчикам', () => {
    const { emit } = installBridge();
    const onStarted = vi.fn();
    const onProgress = vi.fn();
    const onFinished = vi.fn();
    const offStarted = registerDownloadStartedListener(onStarted);
    const offProgress = registerDownloadProgressListener(onProgress);
    const offFinished = registerDownloadsListener(onFinished);
    const unbind = bindDesktopShellEvents({
      onPopupReply: vi.fn(),
      onOpenConversation: vi.fn(),
      onOpenLetter: vi.fn(),
      onOpenUrl: vi.fn(),
    });

    emit('download-started', { id: DOWNLOAD_ID, fileName: 'смета.pdf' });
    emit('download-started', { id: 'bad-id', fileName: 'смета.pdf' });
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledWith({ id: DOWNLOAD_ID, fileName: 'смета.pdf' });

    emit('download-progress', { id: DOWNLOAD_ID, percent: 45 });
    emit('download-progress', { id: DOWNLOAD_ID, percent: 150 });
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith({ id: DOWNLOAD_ID, percent: 45 });

    emit('download-finished', DOWNLOAD_ENTRY);
    emit('download-finished', { ...DOWNLOAD_ENTRY, id: 'не-uuid' });
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onFinished).toHaveBeenCalledWith(DOWNLOAD_ENTRY);

    offStarted();
    offProgress();
    offFinished();
    emit('download-finished', { ...DOWNLOAD_ENTRY, id: '00000000-0000-4000-8000-0000000000d2' });
    expect(onFinished).toHaveBeenCalledTimes(1);

    unbind();
  });
});
