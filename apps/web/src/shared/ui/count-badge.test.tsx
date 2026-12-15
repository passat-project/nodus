// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CountBadge } from '@nodus/ui/components/count-badge';

afterEach(cleanup);

describe('CountBadge (#1195)', () => {
  it('по умолчанию обрезает числа больше 99 как «99+»', () => {
    render(<CountBadge count={170} />);
    expect(screen.getByText('99+')).toBeTruthy();
  });

  it('max={null} показывает реальное число (численность подразделения)', () => {
    render(<CountBadge count={170} max={null} />);
    expect(screen.getByText('170')).toBeTruthy();
  });

  it('prefix сохраняет знак «+» у overflow-счётчика', () => {
    render(<CountBadge count={3} prefix="+" />);
    expect(screen.getByText('+3')).toBeTruthy();
  });

  it('при icon добавляет зазор между иконкой и цифрой', () => {
    render(<CountBadge count={2} icon={<span data-testid="badge-icon" />} />);
    const badge = screen.getByTestId('badge-icon').parentElement;
    expect(badge?.className).toContain('gap-1');
  });

  it('dangerOutline рендерит компактный контурный прямоугольник без заливки с оптически центрированной цифрой', () => {
    render(<CountBadge count={1} tone="dangerOutline" size="sm" />);
    const label = screen.getByText('1');
    const badge = label.parentElement;
    expect(label.className).toContain('optical-center');
    expect(badge?.className).toContain('border-danger/45');
    expect(badge?.className).toContain('rounded');
  });

  it('muted рендерит контрастную графитовую плашку с белой цифрой и микротенью (#1566)', () => {
    render(<CountBadge count={4} tone="muted" size="sm" />);
    const label = screen.getByText('4');
    const badge = label.parentElement;
    expect(badge?.className).toContain('bg-badge-muted');
    expect(badge?.className).toContain('text-badge-muted-foreground');
    expect(badge?.className).toContain('shadow-[var(--badge-muted-shadow)]');
  });
});
