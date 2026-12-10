// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { StructureNodeHead } from './structure-node-head.js';

/**
 * Строка руководителя (#1287): имя и должность — до двух строк, блок
 * центрируется в глобальной зоне; чип справа от имени, по центру его строк.
 * Fallback — одной строкой, если влезает.
 */

const head = {
  id: 'h-1',
  name: 'Клемантович Денис',
  positionName: 'Руководитель BIM',
  avatarUrl: null,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function fakeRange(widths: number[]) {
  return {
    selectNodeContents: vi.fn(),
    getClientRects: () => widths.map((width) => ({ width })),
  } as unknown as Range;
}

describe('StructureNodeHead (#1287)', () => {
  it('имя и должность — до двух строк, чип справа от имени; блок в зоне', () => {
    const { container } = render(<StructureNodeHead head={head} teamCount={4} />);
    const name = screen.getByText(head.name);
    const count = screen.getByTitle(ui.employees.teamCount);
    const position = screen.getByText(head.positionName);
    const block = container.querySelector('[data-structure-field="head"]') as HTMLElement;
    expect(name.className).toContain('line-clamp-2');
    expect(position.className).toContain('line-clamp-2');
    expect(count.previousElementSibling).toBe(name);
    expect(count.parentElement?.className).toContain('items-center');
    expect(block.style.minHeight).toContain('--structure-head-min-h');
    expect(block.className).toContain('justify-center');
  });

  it('ширина имени — по самой широкой строке; чип сразу за именем', async () => {
    vi.spyOn(document, 'createRange').mockReturnValue(fakeRange([120, 80]));
    render(<StructureNodeHead head={head} teamCount={4} />);
    const name = screen.getByText(head.name);
    await waitFor(() => expect(name.style.width).toBe('124px'));
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(name);
  });

  it('ширина имени — в layout-px: зум полотна не сужает строку (#1287)', async () => {
    // Канвас структуры масштабируется transform: scale(0.5): Range вернёт
    // экранные 80px, а ширина в карточке должна остаться 160px.
    vi.spyOn(document, 'createRange').mockReturnValue(fakeRange([80]));
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 100,
      height: 50,
      top: 0,
      left: 0,
      right: 100,
      bottom: 50,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    render(<StructureNodeHead head={head} teamCount={4} />);
    const name = screen.getByText(head.name);
    await waitFor(() => expect(name.style.width).toBe('164px'));
  });

  it('fallback — одной строкой, с чипом', () => {
    render(<StructureNodeHead head={null} teamCount={7} />);
    const fallback = screen.getByText(ui.employees.noHead);
    expect(fallback.className).toContain('line-clamp-2');
    expect(fallback.className).toContain('text-muted-foreground');
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(fallback);
  });

  it('должности нет — второго поля нет', () => {
    render(<StructureNodeHead head={{ ...head, positionName: null }} teamCount={0} />);
    expect(screen.queryByTitle(head.positionName!)).toBeNull();
    const name = screen.getByText(head.name);
    expect(name.parentElement?.children.length).toBe(2);
  });

  it('аватар руководителя 36px, у fallback — пунктирный круг 38px', () => {
    const { container } = render(<StructureNodeHead head={head} teamCount={0} />);
    const avatar = container.querySelector('[data-slot="avatar"]') as HTMLElement;
    expect(avatar.className).toContain('size-[36px]');
    cleanup();
    const second = render(<StructureNodeHead head={null} teamCount={0} />);
    const fallbackAvatar = second.container.querySelector('[title]') as HTMLElement;
    expect(fallbackAvatar.className).toContain('size-[38px]');
  });
});
