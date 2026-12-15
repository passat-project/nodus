// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import {
  COLOR_BACKDROPS,
  PHOTO_BACKDROPS,
  resolvePortalBackdrop,
} from '../../shared/lib/portal-themes.js';
import { useShellStore } from './shell-store.js';
import { ThemeSwitcher } from './theme-switcher.js';

afterEach(() => {
  cleanup();
  useShellStore.setState({ theme: 'light', backdrop: 'default' });
});

describe('ThemeSwitcher и каталог тем периметра (#1566)', () => {
  it('resolvePortalBackdrop возвращает default, photo и theme-зависимый color', () => {
    expect(resolvePortalBackdrop('default', 'light')).toEqual({ kind: 'default' });
    expect(resolvePortalBackdrop('tropical-lagoon', 'light')).toEqual({
      kind: 'photo',
      imageUrl: '/themes/tropical-lagoon.webp',
    });
    const lightSage = resolvePortalBackdrop('soft-sage', 'light');
    const darkSage = resolvePortalBackdrop('soft-sage', 'dark');
    expect(lightSage.kind).toBe('color');
    expect(darkSage.kind).toBe('color');
    expect(lightSage.colorBg).not.toBe(darkSage.colorBg);
  });

  it('поповер переключает светлую/тёмную тему и быстрый фон периметра', () => {
    render(<ThemeSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: ui.topbar.appearance }));

    fireEvent.click(screen.getByRole('radio', { name: ui.appearance.dark }));
    expect(useShellStore.getState().theme).toBe('dark');

    fireEvent.click(
      screen.getByRole('button', { name: ui.appearance.themes['tropical-lagoon'].short }),
    );
    expect(useShellStore.getState().backdrop).toBe('tropical-lagoon');

    fireEvent.click(screen.getByRole('button', { name: ui.appearance.themes.default.short }));
    expect(useShellStore.getState().backdrop).toBe('default');
  });

  it('кнопка «Настроить темы» открывает диалог со всеми 10 фото природы и 5 базовыми тонами', () => {
    render(<ThemeSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: ui.topbar.appearance }));
    fireEvent.click(screen.getByRole('button', { name: ui.appearance.configureThemes }));

    expect(screen.getByText(ui.appearance.dialogTitle)).toBeTruthy();
    expect(screen.getByText(ui.appearance.sectionNature)).toBeTruthy();
    expect(screen.getByText(ui.appearance.sectionCalm)).toBeTruthy();

    for (const photo of PHOTO_BACKDROPS) {
      expect(screen.getByText(ui.appearance.themes[photo.id].name)).toBeTruthy();
    }
    for (const color of COLOR_BACKDROPS) {
      expect(screen.getByText(ui.appearance.themes[color.id].name)).toBeTruthy();
    }

    fireEvent.click(
      screen.getByRole('button', { name: ui.appearance.themes['golden-meadow'].name }),
    );
    expect(useShellStore.getState().backdrop).toBe('golden-meadow');

    fireEvent.click(screen.getByRole('button', { name: ui.appearance.themes['soft-sand'].name }));
    expect(useShellStore.getState().backdrop).toBe('soft-sand');

    fireEvent.click(screen.getByRole('button', { name: ui.appearance.done }));
    expect(screen.queryByText(ui.appearance.dialogTitle)).toBeNull();
  });
});
