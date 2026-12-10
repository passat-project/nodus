// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { StructureHeader } from './structure-header.js';

/** Шапка структуры (#768): «Пригласить» только админу, на узкой ширине
 *  инструменты сжимаются в иконки. Шестерёнка настроек — в шапке страницы
 *  только когда панели отдела нет (#1151). */

afterEach(() => {
  cleanup();
});

const baseProps = {
  staffCount: 9,
  canManage: true,
  panelVisible: false,
  roots: [],
  users: [],
  onInvite: vi.fn(),
  onOpenSettings: vi.fn(),
  onPickDepartment: vi.fn(),
  onPickEmployee: vi.fn(),
};

function renderHeader(props: Partial<Parameters<typeof StructureHeader>[0]> = {}) {
  return render(
    <TooltipProvider>
      <StructureHeader {...baseProps} rowWidth={1200} {...props} />
    </TooltipProvider>,
  );
}

describe('StructureHeader (#768)', () => {
  it('без панели: «Пригласить» текстом, шестерёнка в шапке, поиск полем', () => {
    renderHeader();
    expect(screen.getByRole('button', { name: ui.employees.invite })).toBeTruthy();
    expect(screen.getByRole('button', { name: ui.employees.settingsTitle })).toBeTruthy();
    expect(screen.queryByText(ui.employees.settingsTitle)).toBeNull();
    expect(screen.getByPlaceholderText(ui.employees.structureSearch)).toBeTruthy();
  });

  it('панель открыта: шестерёнки в шапке нет, резерв панели — pr-80', () => {
    renderHeader({ panelVisible: true });
    expect(screen.queryByRole('button', { name: ui.employees.settingsTitle })).toBeNull();
    const header = screen.getByRole('heading', { level: 1 }).parentElement!;
    expect(header.className).toContain('pr-80');
  });

  it('панели нет: шапка во всю ширину с симметричным pr-6, шестерёнка у правого края', () => {
    renderHeader({ panelVisible: false });
    const header = screen.getByRole('heading', { level: 1 }).parentElement!;
    expect(header.className).not.toContain('pr-80');
    expect(header.className).toContain('pr-6');
    expect(screen.getByRole('button', { name: ui.employees.settingsTitle })).toBeTruthy();
  });

  it('узкая шапка с панелью: приглашение иконкой, шестерёнки в шапке нет', () => {
    renderHeader({ rowWidth: 300, panelVisible: true });
    expect(screen.queryByText(ui.employees.invite)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.invite }));
    expect(baseProps.onInvite).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: ui.employees.settingsTitle })).toBeNull();
  });

  it('узкая шапка без панели: шестерёнка остаётся в шапке', () => {
    renderHeader({ rowWidth: 300, panelVisible: false });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.settingsTitle }));
    expect(baseProps.onOpenSettings).toHaveBeenCalled();
  });

  it('без права управления приглашения нет, настройки доступны', () => {
    renderHeader({ canManage: false });
    expect(screen.queryByRole('button', { name: ui.employees.invite })).toBeNull();
    expect(screen.getByRole('button', { name: ui.employees.settingsTitle })).toBeTruthy();
  });

  it('настройки — общая шестерёнка портала: ghost icon-sm, Settings, подсказка', () => {
    renderHeader();
    const button = screen.getByRole('button', { name: ui.employees.settingsTitle });
    expect(button.dataset.variant).toBe('ghost');
    expect(button.getAttribute('data-size')).toBe('icon-sm');
    expect(button.getAttribute('title')).toBe(ui.employees.settingsTitle);
    expect(button.querySelector('svg.lucide-settings')).toBeTruthy();
  });

  it('при панели резерв — CSS-класс панели (один источник с w-80), не JS', () => {
    renderHeader({ rowWidth: 1100, panelVisible: true });
    const header = screen.getByRole('heading', { level: 1 }).parentElement!;
    // pr-80 = 20rem — та же ширина, что w-80 панели: рассинхрон масштаба
    // между JS-константой и CSS больше невозможен (#881, живая приёмка).
    expect(header.className).toContain('pr-80');
    expect(header.style.paddingRight).toBe('');
    expect(header.className).not.toContain('transition-[padding]');
  });

  it('«Пригласить» сжимается в иконку по ДОСТУПНОЙ ширине (страница минус панель)', () => {
    // 650 − 320 = 330 доступных px: текстовой кнопке места уже нет, хотя
    // ширина страницы заметно больше прежнего мёртвого порога 340.
    renderHeader({ rowWidth: 650, panelVisible: true });
    expect(screen.queryByText(ui.employees.invite)).toBeNull();
    expect(screen.getByRole('button', { name: ui.employees.invite })).toBeTruthy();
  });
});
