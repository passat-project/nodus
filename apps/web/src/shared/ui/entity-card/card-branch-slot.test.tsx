// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CardBranchSlot, CardBranchSplitter } from './card-branch-slot.js';

afterEach(cleanup);

describe('CardBranchSlot и CardBranchSplitter (#1266)', () => {
  it('монтирует обёртку в покое (0px), анимирует ширину и снимает transition во время drag', () => {
    const ref = createRef<HTMLDivElement>();
    const { rerender } = render(
      <CardBranchSlot branchRef={ref} open={false} width={320} dragging={false} mounted={false}>
        <div>Дерево</div>
      </CardBranchSlot>,
    );
    expect(ref.current?.style.width).toBe('0px');
    expect(ref.current?.getAttribute('aria-hidden')).toBe('true');
    expect(ref.current?.className).toContain('duration-[240ms]');
    expect(screen.queryByText('Дерево')).toBeNull();

    // Открытие: ширина 320px, внутренний блок держит фиксированные 320px.
    rerender(
      <CardBranchSlot branchRef={ref} open width={320} dragging={false} mounted>
        <div>Дерево</div>
      </CardBranchSlot>,
    );
    expect(ref.current?.style.width).toBe('320px');
    expect(ref.current?.getAttribute('aria-hidden')).toBe('false');
    expect((ref.current?.firstElementChild as HTMLElement).style.width).toBe('320px');
    expect(screen.getByText('Дерево')).not.toBeNull();

    // Во время drag transition снимается, а внутренний блок следует за 100% ширины.
    rerender(
      <CardBranchSlot branchRef={ref} open width={320} dragging mounted>
        <div>Дерево</div>
      </CardBranchSlot>,
    );
    expect(ref.current?.className).not.toContain('duration-[240ms]');
    expect((ref.current?.firstElementChild as HTMLElement).style.width).toBe('100%');
  });

  it('CardBranchSplitter пробрасывает pointerDown и doubleClick на перегородку', () => {
    const onPointerDown = vi.fn();
    const onDoubleClick = vi.fn();
    render(<CardBranchSplitter onPointerDown={onPointerDown} onDoubleClick={onDoubleClick} />);

    const separator = screen.getByRole('separator');
    expect(separator.className).toContain('left-0');
    expect(separator.className).not.toContain('-translate-x');
    fireEvent.pointerDown(separator);
    fireEvent.doubleClick(separator);
    expect(onPointerDown).toHaveBeenCalledTimes(1);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
  });
});
