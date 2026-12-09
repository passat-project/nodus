// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { StructureNodeHead } from './structure-node-head.js';

/**
 * Строка руководителя (#1287): чип идёт сразу после ФИ и получает ширину
 * самой широкой строки имени, а не всей колонки; должность — отдельным полем.
 */

const head = {
  id: 'h-1',
  name: 'Маторинскийухаха Артём',
  positionName: 'Первый заместитель директора-главный инженер',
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
  it('ширина имени — по самой широкой строке; чип сразу за именем', async () => {
    vi.spyOn(document, 'createRange').mockReturnValue(fakeRange([120, 80]));
    render(<StructureNodeHead head={head} teamCount={4} />);
    const live = document.querySelector('[data-structure-field="head-name"]') as HTMLElement;
    await waitFor(() => {
      expect(live.style.width).toBe('124px');
    });
    const count = screen.getByTitle(ui.employees.teamCount);
    expect(count.textContent).toContain('4');
    expect(count.previousElementSibling).toBe(live);
    expect(screen.getByText(head.positionName).getAttribute('data-structure-field')).toBe(
      'position',
    );
  });

  it('руководителя нет — фолбэк по центру своего поля, чип после него', () => {
    render(<StructureNodeHead head={null} teamCount={0} />);
    const fallback = document.querySelector('[data-structure-field="head-name"]') as HTMLElement;
    expect(fallback.textContent).toBe(ui.employees.noHead);
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(fallback);
  });
});
