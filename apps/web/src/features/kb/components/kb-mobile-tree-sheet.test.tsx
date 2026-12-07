// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KbTreeItem } from '@nodus/contracts';

vi.mock('./kb-tree.js', () => ({
  KbTree: ({
    items,
    onSelectPage,
  }: {
    items: readonly KbTreeItem[];
    onSelectPage: (id: string) => void;
  }) => (
    <div data-testid="kb-tree">
      {items.map((item) => (
        <button key={item.id} type="button" onClick={() => onSelectPage(item.id)}>
          {item.title}
        </button>
      ))}
    </div>
  ),
}));

import { KbMobileTreeSheet } from './kb-mobile-tree-sheet.js';

/** Тесты мобильной шторки дерева разделов Базы знаний (#1283). */
describe('KbMobileTreeSheet', () => {
  afterEach(cleanup);

  it('выбирает статью и сразу закрывает шторку', () => {
    const onOpenChange = vi.fn();
    const onSelectPage = vi.fn();
    const items = [{ id: 'p-1', title: 'Регламент БИМ' }] as unknown as KbTreeItem[];

    render(
      <KbMobileTreeSheet
        open
        onOpenChange={onOpenChange}
        spaceId="sp-1"
        items={items}
        selectedPageId={null}
        onSelectPage={onSelectPage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Регламент БИМ' }));
    expect(onSelectPage).toHaveBeenCalledWith('p-1');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
