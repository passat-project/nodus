// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMobileSheetMode } from '@nodus/ui/lib/use-mobile-sheet';

import { TimeSelect } from './time-select.js';

function mockViewport(mobile: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: mobile,
      media: '(max-width: 767.98px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

function SheetModeProbe() {
  const mobile = useMobileSheetMode();
  return <span data-testid="sheet-mode">{String(mobile)}</span>;
}

describe('useMobileSheetMode и мобильный TimeSelect', () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute('data-desktop-shell');
    vi.restoreAllMocks();
  });

  it('useMobileSheetMode синхронно возвращает true в первом рендере на мобильном и false в Tauri', () => {
    mockViewport(true);
    const { rerender } = render(<SheetModeProbe />);
    expect(screen.getByTestId('sheet-mode').textContent).toBe('true');

    document.documentElement.setAttribute('data-desktop-shell', 'true');
    rerender(<SheetModeProbe />);
    expect(screen.getByTestId('sheet-mode').textContent).toBe('false');
  });

  it('TimeSelect на мобильном открывает нижний лист и выбирает значение крупной кнопкой', () => {
    mockViewport(true);
    const onChange = vi.fn();
    render(
      <TimeSelect
        value="09"
        options={['08', '09', '10', '14', '15']}
        label="Часы"
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Часы' }));
    const option = screen.getByRole('option', { name: '14' });
    expect(option).toBeTruthy();

    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith('14');
  });
});
