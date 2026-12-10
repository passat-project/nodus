// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { EmployeeSettingsDialog } from './employee-settings-dialog.js';

/**
 * «Настройки сотрудников» (#1151): шестерёнка открывает общее окно
 * `SettingsSplitDialog` — слева разделы, первый «Должности» выбран, справа
 * его содержимое. Окно закрывается «Закрыть»/Esc, мимо-клик — нет.
 */

const mocks = vi.hoisted(() => ({
  positions: [] as { id: string; name: string; kind: 'management'; sortOrder: number }[],
}));

vi.mock('../../../shared/api/positions.js', () => ({
  usePositions: () => ({ data: mocks.positions }),
}));
vi.mock('./positions-settings-section.js', () => ({
  PositionsSettingsSection: () => <div data-testid="positions-section" />,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderDialog(onClose = vi.fn()) {
  render(<EmployeeSettingsDialog users={[]} canManage onClose={onClose} />);
  return onClose;
}

describe('«Настройки сотрудников» (#1151)', () => {
  it('окно с меню разделов: «Должности» выбран, справа содержимое раздела', () => {
    mocks.positions = [
      { id: 'p-1', name: 'BIM-мастер', kind: 'management', sortOrder: 0 },
      { id: 'p-2', name: 'Инженер', kind: 'management', sortOrder: 1 },
    ];
    renderDialog();
    expect(screen.getByRole('heading', { name: ui.employees.settingsTitle })).toBeTruthy();
    // Фиксированная высота 34rem (680 при масштабе 1.25) — как у настроек типа;
    // таблица должностей скроллится внутри, окно не растёт от длинного списка.
    expect(screen.getByRole('dialog').className).toContain('h-[min(34rem,88vh)]');
    const nav = within(screen.getByRole('tablist', { name: ui.common.sections }));
    const tab = nav.getByRole('tab', { name: /Должности/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(tab.textContent).toContain('2');
    expect(screen.getByTestId('positions-section')).toBeTruthy();
  });

  it('закрывается «Закрыть» и Esc; мимо-клик не закрывает', () => {
    const onClose = renderDialog();
    fireEvent.pointerDown(document.body);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
