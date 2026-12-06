// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockNavigate = vi.fn();

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { toast } from 'sonner';
import { DesktopOnlyPlaceholder } from './desktop-only-placeholder.js';

describe('DesktopOnlyPlaceholder', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockNavigate.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it('отображает заголовок раздела, копирует ссылку и переходит на главную / к сотрудникам', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<DesktopOnlyPlaceholder sectionTitle="Автоматизация" showEmployeesLink />);

    expect(screen.getByText('Автоматизация')).toBeTruthy();
    expect(screen.getByText(ui.mobile.desktopOnly.title)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.desktopOnly.copyLink }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(window.location.href);
      expect(toast.success).toHaveBeenCalledWith(ui.common.linkCopied);
    });

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.desktopOnly.goEmployees }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/company', search: {} });

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.desktopOnly.goHome }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/chat' });
  });
});
