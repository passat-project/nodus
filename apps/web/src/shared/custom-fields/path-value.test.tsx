// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useFileServersStore } from '../desktop/file-servers-store.js';
import { PathValue, splitPathValue } from './path-value.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.nodusDesktop;
  useFileServersStore.setState({ servers: [], loaded: false });
});

/** Тесты `PathValue` на прямое открытие сетевых подпапок UNC и блокировку опасных файлов (#1917). */
describe('PathValue — сетевые подпапки UNC и reveal-only файлы (#1917)', () => {
  it('сетевая подпапка проекта без расширения получает кнопку «Открыть» без ложного предупреждения', async () => {
    const openUncPath = vi.fn(async () => undefined);
    window.nodusDesktop = {
      shellVersion: '1.0.39',
      platform: 'windows',
      openUncPath,
      revealUncPath: vi.fn(async () => undefined),
      syncFileServersPolicy: vi.fn(async () => undefined),
    } as never;
    useFileServersStore.setState({ servers: ['\\\\FS01\\Projects'], loaded: true });

    const folderPath = '\\\\FS01\\Projects\\2026\\Объект А';
    render(<PathValue path={folderPath} hint="text" />);
    expect(screen.queryByText(ui.customFields.value.pathRevealOnly)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.value.openPath }));
    await vi.waitFor(() => expect(openUncPath).toHaveBeenCalledWith(folderPath));
  });

  it('скрипт .bat и файл .v1.2 скрывают «Открыть» и показывают предупреждение reveal-only', () => {
    window.nodusDesktop = {
      shellVersion: '1.0.39',
      platform: 'windows',
      openUncPath: vi.fn(async () => undefined),
      revealUncPath: vi.fn(async () => undefined),
      syncFileServersPolicy: vi.fn(async () => undefined),
    } as never;
    useFileServersStore.setState({ servers: ['\\\\FS01\\Projects'], loaded: true });

    render(<PathValue path={'\\\\FS01\\Projects\\script.bat'} hint="text" />);
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
    expect(screen.getByText(ui.customFields.value.pathRevealOnly)).toBeTruthy();

    cleanup();
    render(<PathValue path={'\\\\FS01\\Projects\\archive.v1.2'} hint="text" />);
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
    expect(screen.getByText(ui.customFields.value.pathRevealOnly)).toBeTruthy();
  });

  it('splitPathValue корректно разбивает путь папки с хвостовым обратным слэшем', () => {
    expect(splitPathValue('\\\\FS01\\Projects\\2026\\Объект А\\')).toEqual({
      dir: '\\\\FS01\\Projects\\2026',
      name: 'Объект А',
    });
  });
});
