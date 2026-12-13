// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldModule } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const mobileState = vi.hoisted(() => ({ isMobile: false }));

vi.mock('../../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => mobileState.isMobile,
}));

vi.mock('../../../../shared/ui/adaptive-sheet.js', () => ({
  AdaptiveSheet: ({
    open,
    title,
    children,
  }: {
    open: boolean;
    title: string;
    children: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));

import { ModuleFilterPicker } from './module-filter-picker.js';

const COUNTS: Record<CustomFieldModule, number> = {
  task: 5,
  letter: 2,
  project: 3,
  node: 1,
  registry: 0,
  resource: 0,
  employee: 4,
  company: 1,
};

afterEach(() => {
  cleanup();
  mobileState.isMobile = false;
});

describe('ModuleFilterPicker — консистентный пикер модулей в «Атрибутах»', () => {
  it('показывает счётчики модулей, выбирает модуль и сбрасывает обратно на «Все модули»', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ModuleFilterPicker
        value="all"
        onChange={onChange}
        totalCount={16}
        countsByModule={COUNTS}
      />,
    );

    const trigger = screen.getByRole('button', {
      name: `${ui.customFields.page.moduleFilter}: ${ui.customFields.page.allModules}`,
    });
    fireEvent.click(trigger);

    expect(document.querySelector('[data-module-count="all"]')?.textContent).toBe('16');
    expect(document.querySelector('[data-module-count="task"]')?.textContent).toBe('5');
    expect(document.querySelector('[data-module-count="registry"]')?.textContent).toBe('0');

    fireEvent.click(screen.getByRole('option', { name: new RegExp(ui.customFields.modules.task) }));
    expect(onChange).toHaveBeenCalledWith('task');

    rerender(
      <ModuleFilterPicker
        value="task"
        onChange={onChange}
        totalCount={16}
        countsByModule={COUNTS}
      />,
    );
    const activeTrigger = screen.getByRole('button', {
      name: `${ui.customFields.page.moduleFilter}: ${ui.customFields.modules.task}`,
    });
    fireEvent.click(activeTrigger);
    fireEvent.click(
      screen.getByRole('option', { name: new RegExp(ui.customFields.page.allModules) }),
    );
    expect(onChange).toHaveBeenCalledWith('all');
  });

  it('на мобильном открывает AdaptiveSheet и позволяет выбрать модуль', () => {
    mobileState.isMobile = true;
    const onChange = vi.fn();
    render(
      <ModuleFilterPicker
        value="all"
        onChange={onChange}
        totalCount={16}
        countsByModule={COUNTS}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: `${ui.customFields.page.moduleFilter}: ${ui.customFields.page.allModules}`,
      }),
    );
    expect(screen.getByRole('dialog', { name: ui.customFields.page.moduleFilter })).toBeTruthy();

    fireEvent.click(
      screen.getByRole('option', { name: new RegExp(ui.customFields.modules.employee) }),
    );
    expect(onChange).toHaveBeenCalledWith('employee');
  });
});
