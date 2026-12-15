// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { usePortalUpdateStore } from '../../features/portal-update/model/portal-update-store.js';
import { useSearchStore } from '../../features/search/model/search-store.js';
import { useShellStore } from './shell-store.js';

vi.mock('../../features/assistant/model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: () => true,
}));
vi.mock('../../features/notifications/components/bell-button.js', () => ({
  NotificationsBellButton: () => <button type="button" data-testid="bell-button" />,
}));
vi.mock('../../features/tasks/components/running-timer-chip.js', () => ({
  RunningTimerChip: () => <div data-testid="timer-chip" />,
}));
vi.mock('./profile-menu.js', () => ({
  ProfileMenu: () => <div data-testid="profile-menu" />,
}));
vi.mock('./download-app-button.js', () => ({
  DownloadAppButton: () => <div data-testid="download-app" />,
}));

import { GlobalUtilities } from './global-utilities.js';

afterEach(() => {
  cleanup();
  useShellStore.setState({ theme: 'light' });
  useAssistantStore.setState({ open: false });
  useSearchStore.setState({ open: false });
  usePortalUpdateStore.setState({ updateAvailable: false, latestVersion: null });
});

describe('GlobalUtilities (#1199): единая правая группа для TopBar и SliderPanel', () => {
  it('в режиме topbar показывает плашку обновления и скачивание десктопа, в card — скрывает их', () => {
    usePortalUpdateStore.setState({ updateAvailable: true });

    const { rerender } = render(<GlobalUtilities surface="topbar" />);
    expect(screen.getByTestId('download-app')).toBeTruthy();
    expect(screen.getByText(ui.desktop.updatePlate)).toBeTruthy();
    expect(screen.getByTestId('bell-button')).toBeTruthy();
    expect(screen.getByTestId('profile-menu')).toBeTruthy();
    expect(screen.getByTestId('timer-chip')).toBeTruthy();

    rerender(<GlobalUtilities surface="card" />);
    expect(screen.queryByTestId('download-app')).toBeNull();
    expect(screen.queryByText(ui.desktop.updatePlate)).toBeNull();
    expect(screen.getByTestId('bell-button')).toBeTruthy();
    expect(screen.getByTestId('profile-menu')).toBeTruthy();
    expect(screen.getByTestId('timer-chip')).toBeTruthy();
  });

  it('кнопки поиска, ассистента и оформления работают прямо из шапки карточки', () => {
    render(<GlobalUtilities surface="card" />);

    fireEvent.click(screen.getByRole('button', { name: ui.topbar.appearance }));
    fireEvent.click(screen.getByRole('radio', { name: ui.appearance.dark }));
    expect(useShellStore.getState().theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: ui.assistant.openHint }));
    expect(useAssistantStore.getState().open).toBe(true);

    fireEvent.click(
      screen.getByRole('button', { name: `${ui.topbar.smartSearch} (${ui.topbar.searchHint})` }),
    );
    expect(useSearchStore.getState().open).toBe(true);
  });
});
