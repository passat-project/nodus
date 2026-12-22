// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../features/whats-new/components/whats-new-panel.js', () => ({
  WhatsNewPanel: () => <div data-testid="lazy-whats-new-panel">Панель</div>,
}));

import { useWhatsNewStore } from '../../features/whats-new/model/whats-new-store.js';
import { WhatsNewPanelHost } from './app-shell-aux.js';

afterEach(() => {
  cleanup();
  useWhatsNewStore.setState({ open: false, openReason: null, seen: {} });
});

describe('WhatsNewPanelHost', () => {
  it('не монтирует ленивую панель до первого открытия и оставляет её смонтированной после закрытия', async () => {
    const { container } = render(<WhatsNewPanelHost />);
    expect(container.innerHTML).toBe('');

    act(() => {
      useWhatsNewStore.setState({ open: true, openReason: 'manual' });
    });

    expect(await screen.findByTestId('lazy-whats-new-panel')).not.toBeNull();

    act(() => {
      useWhatsNewStore.setState({ open: false, openReason: null });
    });

    expect(screen.getByTestId('lazy-whats-new-panel')).not.toBeNull();
  });
});
