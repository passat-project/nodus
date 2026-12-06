// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { TaskChecklistSheet } from './task-checklist-sheet.js';

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('TaskChecklistSheet: плавный GPU-выезд снизу вверх (#1266)', () => {
  it('в закрытом состоянии скрыт за нижним краем, при открытии выезжает и фокусирует ввод', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    const onClose = vi.fn();
    const onChange = vi.fn();
    const { container, rerender } = render(
      <TaskChecklistSheet open={false} items={[]} onChange={onChange} onClose={onClose} />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute('aria-hidden')).toBe('true');
    expect(root.className).toContain('translate-y-full');
    expect(root.className).toContain('duration-[240ms]');

    rerender(<TaskChecklistSheet open items={[]} onChange={onChange} onClose={onClose} />);
    expect(root.getAttribute('aria-hidden')).toBe('false');
    expect(root.className).toContain('translate-y-0');

    const input = screen.getByLabelText(ui.tasks.checklistAdd);
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(root, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
