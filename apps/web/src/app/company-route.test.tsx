// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { CompanyRoute } from './company-route.js';

/**
 * Тесты единого маршрута `/company` (`CompanyRoute`, #1239):
 * сотрудники/структура, отсутствия по флагу `absences`, база знаний по пути
 * `/company/kb*` и флагу `kb`, единая матрица прав `company` со скрытием прав
 * выключенных модулей.
 */

const routerState = vi.hoisted(() => ({
  pathname: '/company',
  search: {} as { view?: string; tab?: string },
}));

const authState = vi.hoisted(() => ({
  modules: ['kb', 'absences'] as string[] | undefined,
}));

const matrixSpy = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: routerState.pathname } }),
  useSearch: () => routerState.search,
}));

vi.mock('../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { modules?: string[] } | null }) => unknown) =>
    selector({ user: { modules: authState.modules } }),
}));

vi.mock('../shared/api/api-mock-config.js', () => ({
  isDomainMocked: () => false,
}));

vi.mock('../features/directory/pages/employees-page.js', () => ({
  EmployeesPage: () => <div data-testid="employees-page">employees</div>,
}));

vi.mock('../features/absences/pages/absences-page.js', () => ({
  AbsencesPage: () => <div data-testid="absences-page">absences</div>,
}));

vi.mock('../features/kb/pages/kb-page.js', () => ({
  KbPage: () => <div data-testid="kb-page">kb</div>,
}));

vi.mock('../shared/access/module-access-matrix.js', () => ({
  ModuleAccessMatrix: (props: { module: string; hiddenPermissions?: ReadonlySet<Permission> }) => {
    matrixSpy(props);
    return <div data-testid="access-matrix">{props.module}</div>;
  },
}));

vi.mock('./shell/system-screens.js', () => ({
  NotFoundScreen: () => <div data-testid="not-found">404</div>,
}));

describe('CompanyRoute (#1239)', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    routerState.pathname = '/company';
    routerState.search = {};
    authState.modules = ['kb', 'absences'];
    matrixSpy.mockClear();
  });

  it('по умолчанию и при ?view=structure рендерит EmployeesPage', () => {
    const { rerender } = render(<CompanyRoute />);
    expect(screen.getByTestId('employees-page')).toBeTruthy();

    routerState.search = { view: 'structure' };
    rerender(<CompanyRoute />);
    expect(screen.getByTestId('employees-page')).toBeTruthy();
  });

  it('при ?view=absences и включённом флаге рендерит AbsencesPage; без флага — EmployeesPage', async () => {
    routerState.search = { view: 'absences' };
    const { rerender } = render(<CompanyRoute />);
    await waitFor(() => expect(screen.getByTestId('absences-page')).toBeTruthy());

    authState.modules = ['kb'];
    rerender(<CompanyRoute />);
    expect(screen.getByTestId('employees-page')).toBeTruthy();
  });

  it('на /company/kb* рендерит KbPage при включённом флаге и NotFoundScreen при выключенном (I10)', async () => {
    routerState.pathname = '/company/kb/pages/00000000-0000-4000-8000-000000000001';
    const { rerender } = render(<CompanyRoute />);
    await waitFor(() => expect(screen.getByTestId('kb-page')).toBeTruthy());

    authState.modules = ['absences'];
    rerender(<CompanyRoute />);
    expect(screen.getByTestId('not-found')).toBeTruthy();
  });

  it('при ?tab=access открывает единую матрицу прав company и скрывает права выключенных модулей', () => {
    routerState.search = { tab: 'access' };
    const { rerender } = render(<CompanyRoute />);
    expect(screen.getByTestId('access-matrix').textContent).toBe('company');
    expect(matrixSpy).toHaveBeenLastCalledWith({
      module: 'company',
      hiddenPermissions: undefined,
    });

    authState.modules = [];
    rerender(<CompanyRoute />);
    const lastCall = matrixSpy.mock.calls.at(-1)?.[0] as {
      module: string;
      hiddenPermissions?: ReadonlySet<Permission>;
    };
    expect(lastCall.module).toBe('company');
    expect(lastCall.hiddenPermissions).toEqual(
      new Set([
        Permission.ABSENCE_MANAGE,
        Permission.ABSENCE_MANAGE_SUBORDINATES,
        Permission.ABSENCE_APPROVE,
        Permission.KB_SPACE_CREATE,
        Permission.KB_MANAGE_ALL,
      ]),
    );
  });
});
