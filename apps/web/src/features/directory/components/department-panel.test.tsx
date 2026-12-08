// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ui } from '@nodus/contracts';

import { usePresenceStore } from '../../../shared/socket/presence-store.js';
import { DepartmentPanel } from './department-panel.js';
import {
  activeIds,
  DEPUTY_ID,
  HEAD_ID,
  node,
  ORPHAN_ID,
  users,
} from './department-panel.test-fixtures.js';

/** Рендер с изолированным QueryClient (EmployeePresenceAvatar читает useEmployeePresence). */
function render(uiNode: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

/**
 * Правая панель подразделения (#768, вердикт 03.12.2026): три группы —
 * «Руководитель» (один, даже не член), «Заместители» (даже не члены) и
 * «Подчинённые» (активные члены; в главной карточке — ещё и без
 * подразделения/с архивным). Подписей ролей справа у строк нет. Уволенные в
 * структуре не показываются, секции по managerId нет. Действия строки —
 * отдельный тест `department-panel-row-actions.test.tsx` (#883).
 */

vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));

const labelText = (label: string) => screen.getByText(label).textContent;

afterEach(() => {
  cleanup();
});

function mount(overrides: { mainCard?: boolean; highlightUserId?: string | null } = {}) {
  render(
    <DepartmentPanel
      mainCard={overrides.mainCard ?? false}
      node={node}
      users={users}
      activeDepartmentIds={activeIds}
      highlightUserId={overrides.highlightUserId ?? null}
      topShift={0}
      onInvite={vi.fn()}
      onEdit={vi.fn()}
      onTransfer={vi.fn()}
      onDelete={vi.fn()}
      canManage={false}
    />,
  );
}

describe('DepartmentPanel: группы и активные сотрудники (#768)', () => {
  it('руководители и подчинённые считаются по активным; уволенный не показан', () => {
    mount();

    expect(labelText(ui.employees.panelHead)).toBe(ui.employees.panelHead);
    expect(labelText(ui.employees.deputies)).toBe(`${ui.employees.deputies}1`);
    expect(labelText(ui.employees.subordinates)).toBe(`${ui.employees.subordinates}2`);
    expect(screen.getAllByText('member-active').length).toBeGreaterThan(0);
    expect(screen.queryByText('member-dismissed')).toBeNull();
    // И руководитель, и зам — в своих группах, в «Подчинённых» не дублируются.
    expect(screen.getAllByText(HEAD_ID)).toHaveLength(1);
    expect(screen.getAllByText(DEPUTY_ID)).toHaveLength(1);
  });

  it('роль читается из заголовка группы: подписей ролей в строках нет', () => {
    mount();

    expect(screen.getByText(ui.employees.panelHead)).toBeTruthy();
    expect(screen.getByText(ui.employees.deputies)).toBeTruthy();
    expect(screen.getByText(ui.employees.subordinates)).toBeTruthy();

    const headRow = screen.getByText(HEAD_ID).closest('[data-employee-id]') as HTMLElement;
    expect(headRow.textContent).not.toContain(ui.employees.fieldHead);
    const deputyRow = screen.getByText(DEPUTY_ID).closest('[data-employee-id]') as HTMLElement;
    expect(deputyRow.textContent).not.toContain(ui.employees.fieldDeputy);
  });

  it('в главной карточке компании в «Подчинённых» — сотрудники без подразделения и с архивным', () => {
    mount({ mainCard: true });

    expect(labelText(ui.employees.subordinates)).toBe(`${ui.employees.subordinates}4`);
    expect(screen.getAllByText(ORPHAN_ID).length).toBeGreaterThan(0);
    expect(screen.getAllByText('archived-member').length).toBeGreaterThan(0);
  });

  it('в меню панели нет «Добавить подразделение»: создание — плюсом на карточке', async () => {
    const onInvite = vi.fn();
    render(
      <DepartmentPanel
        mainCard={false}
        node={node}
        users={users}
        activeDepartmentIds={activeIds}
        highlightUserId={null}
        topShift={0}
        onInvite={onInvite}
        onEdit={vi.fn()}
        onTransfer={vi.fn()}
        onDelete={vi.fn()}
        canManage
      />,
    );

    const trigger = screen.getByRole('button', { name: ui.employees.departmentActions });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
    fireEvent.click(trigger);

    expect(
      await screen.findByRole('menuitem', { name: new RegExp(ui.employees.inviteToDepartment) }),
    ).toBeTruthy();
    expect(
      screen.getByRole('menuitem', { name: new RegExp(ui.employees.transferFromDepartment) }),
    ).toBeTruthy();
    expect(
      screen.getByRole('menuitem', { name: new RegExp(ui.employees.deleteDepartment) }),
    ).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: ui.employees.addSubdepartment })).toBeNull();

    fireEvent.click(
      screen.getByRole('menuitem', { name: new RegExp(ui.employees.inviteToDepartment) }),
    );
    expect(onInvite).toHaveBeenCalledWith(node.id);
  });

  it('меню панели: правка, перевод и удаление вызывают колбэки узла', async () => {
    const onEdit = vi.fn();
    const onTransfer = vi.fn();
    const onDelete = vi.fn();
    render(
      <DepartmentPanel
        mainCard={false}
        node={node}
        users={users}
        activeDepartmentIds={activeIds}
        highlightUserId={null}
        topShift={0}
        onInvite={vi.fn()}
        onEdit={onEdit}
        onTransfer={onTransfer}
        onDelete={onDelete}
        canManage
      />,
    );

    const trigger = screen.getByRole('button', { name: ui.employees.departmentActions });
    const openMenu = async () => {
      fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
      fireEvent.click(trigger);
      return screen.findByRole('menuitem', {
        name: new RegExp(ui.employees.editDepartmentAction),
      });
    };

    fireEvent.click(await openMenu());
    expect(onEdit).toHaveBeenCalledWith(node);

    await openMenu();
    fireEvent.click(
      screen.getByRole('menuitem', { name: new RegExp(ui.employees.transferFromDepartment) }),
    );
    expect(onTransfer).toHaveBeenCalledWith(node);

    await openMenu();
    fireEvent.click(
      screen.getByRole('menuitem', { name: new RegExp(ui.employees.deleteDepartment) }),
    );
    expect(onDelete).toHaveBeenCalledWith(node);
  });

  it('у главной карточки компании в меню панели нет удаления (#881, #1118)', async () => {
    render(
      <DepartmentPanel
        mainCard
        node={node}
        users={users}
        activeDepartmentIds={activeIds}
        highlightUserId={null}
        topShift={0}
        onInvite={vi.fn()}
        onEdit={vi.fn()}
        onTransfer={vi.fn()}
        onDelete={vi.fn()}
        canManage
      />,
    );

    const trigger = screen.getByRole('button', { name: ui.employees.departmentActions });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
    fireEvent.click(trigger);

    expect(
      await screen.findByRole('menuitem', { name: new RegExp(ui.employees.editDepartmentAction) }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('menuitem', { name: new RegExp(ui.employees.deleteDepartment) }),
    ).toBeNull();
  });

  it('секции «Подчинённые руководителя» по managerId больше нет', () => {
    mount();
    expect(screen.queryByText('Подчинённые руководителя')).toBeNull();
  });

  it('тесная шапка: шестерёнка настроек переезжает в шапку панели (#1151)', () => {
    const onOpenSettings = vi.fn();
    render(
      <DepartmentPanel
        mainCard={false}
        node={node}
        users={users}
        activeDepartmentIds={activeIds}
        highlightUserId={null}
        topShift={0}
        onInvite={vi.fn()}
        onEdit={vi.fn()}
        onTransfer={vi.fn()}
        onDelete={vi.fn()}
        settingsFallback
        onOpenSettings={onOpenSettings}
        canManage={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.settingsTitle }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('строка сотрудника в структуре показывает компактную точку присутствия 6px (#1225)', () => {
    usePresenceStore.getState().reset();
    usePresenceStore.getState().setStatus(HEAD_ID, 'online');
    mount();
    const headRow = document.querySelector(`[data-employee-id="${HEAD_ID}"]`);
    const dot = headRow?.querySelector('[data-presence="online"]');
    expect(dot).not.toBeNull();
    expect(dot?.className).toContain('size-[6px]');
    usePresenceStore.getState().reset();
  });
});
