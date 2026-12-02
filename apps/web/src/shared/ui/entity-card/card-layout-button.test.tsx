// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { CardLayoutButton } from './card-layout-button.js';

afterEach(() => {
  cleanup();
});

describe('CardLayoutButton (#1199): разделение и соединение областей вкладок', () => {
  it('при одной области показывает «Разделить» и вызывает onSplit', () => {
    const onSplit = vi.fn();
    const onMerge = vi.fn();
    render(<CardLayoutButton groupCount={1} onSplit={onSplit} onMerge={onMerge} />);

    fireEvent.click(screen.getByRole('button', { name: ui.cardTabs.split }));
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onMerge).not.toHaveBeenCalled();
  });

  it('при двух областях показывает «Соединить» и вызывает onMerge', () => {
    const onSplit = vi.fn();
    const onMerge = vi.fn();
    render(<CardLayoutButton groupCount={2} onSplit={onSplit} onMerge={onMerge} />);

    fireEvent.click(screen.getByRole('button', { name: ui.cardTabs.merge }));
    expect(onMerge).toHaveBeenCalledTimes(1);
    expect(onSplit).not.toHaveBeenCalled();
  });
});
