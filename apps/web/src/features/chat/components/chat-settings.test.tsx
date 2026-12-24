// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { useChatPrefs } from '../../../shared/chat/chat-prefs.js';
import { ChatSettings } from './chat-settings.js';

const mockCompress = vi.fn<() => Promise<string>>();

vi.mock('../../../shared/chat/chat-wallpaper-upload.js', () => ({
  compressCustomWallpaper: (...args: []) => mockCompress(...args),
}));

vi.mock('../../../shared/ui/use-person-avatar-url.js', () => ({
  usePersonAvatarUrl: () => null,
}));

afterEach(() => {
  cleanup();
  mockCompress.mockReset();
  useChatPrefs.setState({
    align: 'one',
    wallpaperId: 'default',
    customPhotoUrl: null,
    suppressPopupsOnScreenBusy: true,
  });
  useAuthStore.setState({ user: null });
});

describe('ChatSettings: выбор фона мессенджера и выравнивание (#1652)', () => {
  it('переключает фон на пейзаж, возвращает на Стандартный и меняет выравнивание', () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'test@nodus.by', displayName: 'Анна Петрова', permissions: [] },
    });
    render(<ChatSettings />);

    // По умолчанию выбран Стандартный фон и выравнивание «С одной стороны».
    const defaultBtn = screen.getByRole('button', { name: ui.chat.wallpaperDefaultName });
    expect(defaultBtn.getAttribute('aria-pressed')).toBe('true');

    const meadowBtn = screen.getByRole('button', {
      name: ui.appearance.themes['alpine-meadow'].name,
    });
    fireEvent.click(meadowBtn);
    expect(useChatPrefs.getState().wallpaperId).toBe('alpine-meadow');
    expect(meadowBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('radio', { name: ui.chat.alignBoth }));
    expect(useChatPrefs.getState().align).toBe('both');

    fireEvent.click(defaultBtn);
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
  });

  it('загружает собственную картинку, показывает кнопки замены/удаления и удаляет её', async () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'test@nodus.by', displayName: 'Анна Петрова', permissions: [] },
    });
    mockCompress.mockResolvedValue('data:image/webp;base64,TEST');
    const { container } = render(<ChatSettings />);

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['abc'], 'bg.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(useChatPrefs.getState().wallpaperId).toBe('custom');
      expect(useChatPrefs.getState().customPhotoUrl).toBe('data:image/webp;base64,TEST');
    });

    expect(screen.getByRole('button', { name: ui.chat.wallpaperCustomReplace })).toBeTruthy();
    const removeBtn = screen.getByRole('button', { name: ui.chat.wallpaperCustomRemove });
    fireEvent.click(removeBtn);

    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();
    expect(useChatPrefs.getState().wallpaperId).toBe('default');
  });

  it('показывает сообщение об ошибке при сбое чтения пользовательского файла', async () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'test@nodus.by', displayName: 'Анна Петрова', permissions: [] },
    });
    mockCompress.mockRejectedValue(new Error('bad image'));
    const { container } = render(<ChatSettings />);

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['bad'], 'broken.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(ui.chat.wallpaperCustomError)).toBeTruthy();
    });
  });

  it('игнорирует устаревший результат загрузки, если пользователь переключил фон во время сжатия', async () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'test@nodus.by', displayName: 'Анна Петрова', permissions: [] },
    });
    let resolveUpload: ((value: string) => void) | undefined;
    mockCompress.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const { container } = render(<ChatSettings />);

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['abc'], 'slow.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    // Пока картинка сжимается, пользователь выбрал готовый пейзаж.
    fireEvent.click(
      screen.getByRole('button', { name: ui.appearance.themes['alpine-meadow'].name }),
    );
    expect(useChatPrefs.getState().wallpaperId).toBe('alpine-meadow');

    // Позднее завершение сжатия не должно перезаписать выбранный пейзаж.
    resolveUpload?.('data:image/webp;base64,LATE');
    await Promise.resolve();
    await Promise.resolve();

    expect(useChatPrefs.getState().wallpaperId).toBe('alpine-meadow');
    expect(useChatPrefs.getState().customPhotoUrl).toBeNull();
  });

  it('переключает тумблер скрытия всплывающих карточек при демонстрации и записи экрана (#1844)', () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'test@nodus.by', displayName: 'Анна Петрова', permissions: [] },
    });
    render(<ChatSettings />);

    const toggle = screen.getByRole('switch', {
      name: ui.chat.suppressPopupsOnScreenBusyLabel,
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(useChatPrefs.getState().suppressPopupsOnScreenBusy).toBe(true);

    fireEvent.click(toggle);
    expect(useChatPrefs.getState().suppressPopupsOnScreenBusy).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(useChatPrefs.getState().suppressPopupsOnScreenBusy).toBe(true);
  });
});
