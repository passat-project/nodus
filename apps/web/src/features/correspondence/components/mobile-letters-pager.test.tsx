// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type LetterBox } from '@nodus/contracts';

import { MobileLettersPager } from './mobile-letters-pager.js';

vi.mock('../../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({
    data: {
      newIncoming: 4,
      newBuckets: { urgent: 0, important: 4, normal: 0, quiet: 0 },
      incomingBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    },
  }),
}));

vi.mock('./letters-table.js', () => ({
  LettersTable: ({
    box,
    isActiveTab,
    mobileOverlayHost,
  }: {
    box: LetterBox;
    isActiveTab?: boolean;
    mobileOverlayHost?: HTMLElement | null;
  }) => (
    <div
      data-testid={`letters-box-${box}`}
      data-active={String(Boolean(isActiveTab))}
      data-has-overlay={String(Boolean(mobileOverlayHost))}
    >
      Ящик {box}
    </div>
  ),
}));

describe('MobileLettersPager', () => {
  afterEach(cleanup);

  it('показывает вкладки Новые/Входящие/Исходящие с бейджем, неподвижным overlay-слоем и переключением', () => {
    const onBoxChange = vi.fn();
    render(<MobileLettersPager activeBox="new" canRegister onBoxChange={onBoxChange} />);

    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs[0]).toContain(ui.letters.tabs.new);
    expect(tabs[0]).toContain('4');
    expect(tabs[1]).toBe(ui.letters.tabs.incoming);
    expect(tabs[2]).toBe(ui.letters.tabs.outgoing);

    const activePanel = screen.getByTestId('letters-box-new');
    expect(activePanel.dataset.active).toBe('true');
    expect(activePanel.dataset.hasOverlay).toBe('true');

    fireEvent.click(screen.getByRole('tab', { name: ui.letters.tabs.incoming }));
    expect(onBoxChange).toHaveBeenCalledWith('incoming');
  });

  it('без права регистрации скрывает вкладку «Новые» и оставляет Входящие/Исходящие', () => {
    render(<MobileLettersPager activeBox="incoming" canRegister={false} onBoxChange={vi.fn()} />);

    const tabs = screen.getAllByRole('tab').map((t) => t.textContent);
    expect(tabs).toEqual([ui.letters.tabs.incoming, ui.letters.tabs.outgoing]);
  });
});
