// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DRAWER_DURATION_MS,
  DRAWER_EASING,
  DRAWER_OVERLAY_TRANSITION,
  DRAWER_SURFACE_TRANSITION,
  DRAWER_WIDTH_OPACITY_TRANSITION,
  DRAWER_WIDTH_TRANSITION,
  useLastPresent,
  usePresenceValue,
} from './drawer-motion.js';

/** Тестовый компонент-проба для проверки удержания значения в `useLastPresent`. */
function LastPresentProbe({ value }: { value: string | null | undefined }) {
  const shown = useLastPresent(value);
  return <span data-testid="shown">{shown ?? 'empty'}</span>;
}

/** Тестовый компонент-проба для проверки временного удержания контента на закрытии. */
function PresenceValueProbe({
  value,
  holdMs,
}: {
  value: string | null | undefined;
  holdMs?: number;
}) {
  const shown = usePresenceValue(value, holdMs);
  return <span data-testid="presence">{shown ?? 'empty'}</span>;
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('drawer-motion: единый стандарт движения выдвижных панелей (#1266)', () => {
  it('экспортирует согласованные длительность, кривую и Tailwind-классы переходов', () => {
    expect(DRAWER_DURATION_MS).toBe(240);
    expect(DRAWER_EASING).toBe('cubic-bezier(0.32, 0.72, 0, 1)');
    for (const token of [
      DRAWER_WIDTH_TRANSITION,
      DRAWER_WIDTH_OPACITY_TRANSITION,
      DRAWER_SURFACE_TRANSITION,
      DRAWER_OVERLAY_TRANSITION,
    ]) {
      expect(token).toContain('duration-[240ms]');
      expect(token).toContain('ease-[cubic-bezier(0.32,0.72,0,1)]');
    }
  });

  it('useLastPresent удерживает последнее значение при переходе к null/undefined', () => {
    const { rerender } = render(<LastPresentProbe value={null} />);
    expect(screen.getByTestId('shown').textContent).toBe('empty');

    rerender(<LastPresentProbe value="Папка ОВ" />);
    expect(screen.getByTestId('shown').textContent).toBe('Папка ОВ');

    // Закрытие панели (value → null): последнее содержимое остаётся до конца анимации.
    rerender(<LastPresentProbe value={null} />);
    expect(screen.getByTestId('shown').textContent).toBe('Папка ОВ');

    rerender(<LastPresentProbe value={undefined} />);
    expect(screen.getByTestId('shown').textContent).toBe('Папка ОВ');

    // Открытие новой сущности синхронно подменяет удержанное значение.
    rerender(<LastPresentProbe value="Папка КР" />);
    expect(screen.getByTestId('shown').textContent).toBe('Папка КР');
  });

  it('usePresenceValue держит содержимое ровно на время закрытия, затем очищает и отменяет таймер при повторном открытии', () => {
    vi.useFakeTimers();
    const { rerender } = render(<PresenceValueProbe value="Тред 1" holdMs={240} />);
    expect(screen.getByTestId('presence').textContent).toBe('Тред 1');

    // Закрываем: пока идёт анимация, содержимое не пропадает.
    rerender(<PresenceValueProbe value={null} holdMs={240} />);
    expect(screen.getByTestId('presence').textContent).toBe('Тред 1');

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByTestId('presence').textContent).toBe('Тред 1');

    // Повторное открытие до конца закрытия отменяет размонтаж.
    rerender(<PresenceValueProbe value="Тред 2" holdMs={240} />);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('presence').textContent).toBe('Тред 2');

    // Полное закрытие: после завершения transition значение очищается.
    rerender(<PresenceValueProbe value={null} holdMs={240} />);
    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(screen.getByTestId('presence').textContent).toBe('empty');
  });
});
