// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SectionErrorBoundary } from './section-error-boundary.js';

/** Пробный компонент, бросающий ошибку рендера по флагу `boom`. */
function Fragile({ boom }: { boom: boolean }) {
  if (boom) throw new Error('сбой виджета');
  return <div>Виджет работает</div>;
}

/**
 * Юнит-тесты локальной границы ошибок React (`SectionErrorBoundary`, OPS-06).
 */
describe('SectionErrorBoundary (OPS-06)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('перехватывает ошибку рендера, показывает заглушку и восстанавливается по кнопке повтора или resetKey', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;
    function Dynamic() {
      return <Fragile boom={shouldThrow} />;
    }

    const { rerender } = render(
      <SectionErrorBoundary resetKey="k1" fallbackText="Ошибка блока">
        <Dynamic />
      </SectionErrorBoundary>,
    );
    expect(screen.getByText('Ошибка блока')).toBeTruthy();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.retry }));
    expect(screen.getByText('Виджет работает')).toBeTruthy();

    // Повторное падение и сброс через смену `resetKey`.
    shouldThrow = true;
    rerender(
      <SectionErrorBoundary resetKey="k1" fallbackText="Ошибка блока">
        <Dynamic />
      </SectionErrorBoundary>,
    );
    expect(screen.getByText('Ошибка блока')).toBeTruthy();

    shouldThrow = false;
    rerender(
      <SectionErrorBoundary resetKey="k2" fallbackText="Ошибка блока">
        <Dynamic />
      </SectionErrorBoundary>,
    );
    expect(screen.getByText('Виджет работает')).toBeTruthy();
  });
});
