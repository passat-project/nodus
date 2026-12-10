// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { EdgeCurveContextMenu } from './edge-curve-menu.js';

afterEach(cleanup);

describe('EdgeCurveContextMenu (#1389)', () => {
  it('отображает два режима связи с отметкой активного и вызывает onSelectCurve + onClose', () => {
    const onSelectCurve = vi.fn();
    const onClose = vi.fn();
    render(
      <EdgeCurveContextMenu
        menu={{ edgeId: 'e1', curve: 'orthogonal', x: 120, y: 140 }}
        onSelectCurve={onSelectCurve}
        onClose={onClose}
      />,
    );

    const ortho = screen.getByRole('menuitemradio', { name: ui.automation.edgeCurveOrthogonal });
    const bezier = screen.getByRole('menuitemradio', { name: ui.automation.edgeCurveBezier });
    expect(ortho.getAttribute('aria-checked')).toBe('true');
    expect(bezier.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(bezier);
    expect(onSelectCurve).toHaveBeenCalledWith('e1', 'bezier');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('закрывается по Escape и не рендерится при menu = null', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <EdgeCurveContextMenu
        menu={{ edgeId: 'e1', curve: 'bezier', x: 50, y: 50 }}
        onSelectCurve={vi.fn()}
        onClose={onClose}
      />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<EdgeCurveContextMenu menu={null} onSelectCurve={vi.fn()} onClose={onClose} />);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
