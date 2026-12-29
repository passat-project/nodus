// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OfficeConfig } from '@nodus/contracts';

const mockIsDesktopShell = vi.fn(() => false);
const mockOpenOrFocusFileTab = vi.fn();

vi.mock('../desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => mockIsDesktopShell(),
}));

vi.mock('../lib/tab-bridge.js', () => ({
  openOrFocusFileTab: (...args: unknown[]) => mockOpenOrFocusFileTab(...args),
}));

import {
  buildFilePageUrl,
  isDocumentForNewTab,
  newTabClickOptions,
  openDocumentInNewTab,
} from './open-file-tab.js';

const OFFICE_CONFIG: OfficeConfig = {
  enabled: true,
  editEnabled: true,
  maxViewBytes: 10_000_000,
};

describe('open-file-tab (#2012)', () => {
  afterEach(() => {
    mockIsDesktopShell.mockReset().mockReturnValue(false);
    mockOpenOrFocusFileTab.mockReset();
    vi.restoreAllMocks();
  });

  it('newTabClickOptions распознаёт Ctrl/Cmd/Shift+клик и игнорирует Alt', () => {
    expect(newTabClickOptions({ ctrlKey: false, metaKey: false, shiftKey: false })).toBeUndefined();
    expect(newTabClickOptions({ ctrlKey: true, metaKey: false, shiftKey: false })).toEqual({
      newTab: true,
    });
    expect(newTabClickOptions({ ctrlKey: false, metaKey: true, shiftKey: false })).toEqual({
      newTab: true,
    });
    expect(newTabClickOptions({ ctrlKey: false, metaKey: false, shiftKey: true })).toEqual({
      newTab: true,
    });
    expect(
      newTabClickOptions({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: true }),
    ).toBeUndefined();
  });

  it('buildFilePageUrl кодирует fileId и добавляет ?page только при странице > 1', () => {
    expect(buildFilePageUrl('file/with spaces?a=1')).toBe('/files/file%2Fwith%20spaces%3Fa%3D1');
    expect(buildFilePageUrl('f-1', 1)).toBe('/files/f-1');
    expect(buildFilePageUrl('f-1', 7)).toBe('/files/f-1?page=7');
  });

  it('isDocumentForNewTab классифицирует документы, медиа и неподдерживаемые форматы', () => {
    expect(
      isDocumentForNewTab(
        { name: 'report.pdf', mime: 'application/pdf', size: 1024 },
        OFFICE_CONFIG,
      ),
    ).toBe(true);
    expect(
      isDocumentForNewTab(
        {
          name: 'contract.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 2048,
        },
        { ...OFFICE_CONFIG, enabled: false },
      ),
    ).toBe(true);
    expect(
      isDocumentForNewTab(
        {
          name: 'budget.xlsx',
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size: 4096,
        },
        OFFICE_CONFIG,
      ),
    ).toBe(true);
    expect(
      isDocumentForNewTab({ name: 'notes.txt', mime: 'text/plain', size: 512 }, OFFICE_CONFIG),
    ).toBe(true);
    expect(
      isDocumentForNewTab(
        { name: 'data.json', mime: 'application/json', size: 512 },
        OFFICE_CONFIG,
      ),
    ).toBe(true);

    // Слишком большой офисный файл — карточка скачивания, не новая вкладка.
    expect(
      isDocumentForNewTab(
        {
          name: 'huge.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 20_000_000,
        },
        OFFICE_CONFIG,
      ),
    ).toBe(false);

    // Фото, видео, аудио и архивы/чертежи остаются вне новой вкладки.
    expect(
      isDocumentForNewTab({ name: 'photo.png', mime: 'image/png', size: 1024 }, OFFICE_CONFIG),
    ).toBe(false);
    expect(
      isDocumentForNewTab({ name: 'clip.mp4', mime: 'video/mp4', size: 1024 }, OFFICE_CONFIG),
    ).toBe(false);
    expect(
      isDocumentForNewTab({ name: 'voice.ogg', mime: 'audio/ogg', size: 1024 }, OFFICE_CONFIG),
    ).toBe(false);
    expect(
      isDocumentForNewTab(
        { name: 'archive.zip', mime: 'application/zip', size: 1024 },
        OFFICE_CONFIG,
      ),
    ).toBe(false);
    expect(
      isDocumentForNewTab(
        { name: 'plan.dwg', mime: 'application/octet-stream', size: 1024 },
        OFFICE_CONFIG,
      ),
    ).toBe(false);
  });

  it('openDocumentInNewTab в десктоп-оболочке вызывает openOrFocusFileTab с фокусом и фоновым режимом', () => {
    mockIsDesktopShell.mockReturnValue(true);

    expect(openDocumentInNewTab({ fileId: 'f-1', name: 'Договор.pdf' })).toBe(true);
    expect(mockOpenOrFocusFileTab).toHaveBeenCalledWith('/files/f-1', {
      focus: true,
      title: 'Договор.pdf',
    });

    expect(
      openDocumentInNewTab(
        { fileId: 'f-2', name: 'Смета.xlsx', initialPage: 3 },
        { background: true },
      ),
    ).toBe(true);
    expect(mockOpenOrFocusFileTab).toHaveBeenLastCalledWith('/files/f-2?page=3', {
      focus: false,
      title: 'Смета.xlsx',
    });
  });

  it('openDocumentInNewTab в браузере открывает новую вкладку, обнуляет opener и возвращает false при блокировке попапа', () => {
    const fakeWin = { opener: window } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin);

    expect(openDocumentInNewTab({ fileId: 'f-3', name: 'Схема.pdf' })).toBe(true);
    expect(openSpy).toHaveBeenCalledWith('/files/f-3', '_blank');
    expect(fakeWin.opener).toBeNull();

    openSpy.mockReturnValue(null);
    expect(openDocumentInNewTab({ fileId: 'f-4', name: 'Схема.pdf' })).toBe(false);
  });
});
