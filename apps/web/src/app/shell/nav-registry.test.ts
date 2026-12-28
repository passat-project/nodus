import { BriefcaseBusiness, Building2 } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import { absencesAvailable } from '../../shared/api/absences-available.js';
import { kbAvailable } from '../../shared/api/kb-available.js';
import { isSplitWindowPath, NAV_MODULES, RAIL_MODULES, visibleNavTabs } from './nav-registry.js';

vi.mock('../../shared/api/absences-available.js', () => ({
  absencesAvailable: vi.fn(() => false),
}));

vi.mock('../../shared/api/kb-available.js', () => ({
  kbAvailable: vi.fn(() => false),
}));

/**
 * Вкладка «Права доступа» (#379, ADR-0034): у раздела с правами в каталоге
 * она есть и стоит последней; у раздела без прав — нет по построению.
 */

describe('реестр навигации: вкладка «Права доступа» (#379)', () => {
  it('у «Автоматизации» вкладка access последняя', () => {
    const automation = NAV_MODULES.find((module) => module.id === 'automation')!;
    expect(automation.tabs.map((tab) => tab.id)).toEqual([
      'processes',
      'fields',
      'registries',
      'resources',
      'access',
    ]);
    const access = automation.tabs.at(-1)!;
    expect(access.search).toEqual({ tab: 'access' });
    expect(access.isActive(new URLSearchParams('tab=access'), [])).toBe(true);
    expect(access.isActive(new URLSearchParams('tab=fields'), [])).toBe(false);
  });

  it('«Процессы» неактивны при tab=access, по умолчанию — активны', () => {
    const automation = NAV_MODULES.find((module) => module.id === 'automation')!;
    const processes = automation.tabs.find((tab) => tab.id === 'processes')!;
    expect(processes.isActive(new URLSearchParams('tab=access'), [])).toBe(false);
    expect(processes.isActive(new URLSearchParams(''), [])).toBe(true);
  });

  it('у «Задач» и «Проектов» вкладка access последняя; у «Главной» её нет (#1961)', () => {
    const home = NAV_MODULES.find((module) => module.id === 'home')!;
    expect(home.tabs).toEqual([]);
    const tasks = NAV_MODULES.find((module) => module.id === 'tasks')!;
    expect(tasks.tabs.map((tab) => tab.id)).toEqual(['kanban', 'list', 'access']);
    expect(
      tasks.tabs.find((t) => t.id === 'kanban')!.isActive(new URLSearchParams('tab=access'), []),
    ).toBe(false);
    expect(
      tasks.tabs.find((t) => t.id === 'access')!.isActive(new URLSearchParams('tab=access'), []),
    ).toBe(true);
    const projects = NAV_MODULES.find((module) => module.id === 'projects')!;
    expect(projects.tabs.map((tab) => tab.id)).toEqual(['list', 'access']);
    expect(
      projects.tabs.find((t) => t.id === 'list')!.isActive(new URLSearchParams('tab=access'), []),
    ).toBe(false);
    expect(
      projects.tabs.find((t) => t.id === 'access')!.isActive(new URLSearchParams('tab=access'), []),
    ).toBe(true);
  });

  it('«Компания» объединяет сотрудников, структуру, отсутствия, БЗ и права; иконки Company/CRM обновлены (#1239)', () => {
    const company = NAV_MODULES.find((module) => module.id === 'company')!;
    const crm = NAV_MODULES.find((module) => module.id === 'crm')!;
    expect(company).toBeDefined();
    expect(company.to).toBe('/company');
    expect(company.icon).toBe(Building2);
    expect(crm.icon).toBe(BriefcaseBusiness);
    expect(NAV_MODULES.map((m) => m.id)).not.toContain('employees');
    expect(NAV_MODULES.map((m) => m.id)).not.toContain('kb');

    expect(company.tabs.map((tab) => tab.id)).toEqual([
      'employees',
      'structure',
      'absences',
      'kb',
      'access',
    ]);
    const tab = (id: string) => company.tabs.find((item) => item.id === id)!;
    expect(tab('employees').isActive(new URLSearchParams(''), [], '/company')).toBe(true);
    expect(tab('employees').isActive(new URLSearchParams('view=structure'), [], '/company')).toBe(
      false,
    );
    expect(tab('structure').isActive(new URLSearchParams('view=structure'), [], '/company')).toBe(
      true,
    );
    expect(tab('structure').isActive(new URLSearchParams(''), [], '/company')).toBe(false);

    // Вкладка «База знаний» живёт на `/company/kb*` и включает splitWindow только там.
    const kb = tab('kb');
    expect(kb.to).toBe('/company/kb');
    expect(kb.enabled).toBe(kbAvailable);
    expect(kb.isActive(new URLSearchParams(''), [], '/company/kb')).toBe(true);
    expect(kb.isActive(new URLSearchParams(''), [], '/company/kb/pages/123')).toBe(true);
    expect(kb.isActive(new URLSearchParams(''), [], '/company')).toBe(false);
    expect(tab('employees').isActive(new URLSearchParams(''), [], '/company/kb')).toBe(false);
    expect(tab('access').isActive(new URLSearchParams('tab=access'), [], '/company/kb')).toBe(
      false,
    );

    // Если хотя бы одна вкладка модуля требует полную ширину (сплит-окно или «Права доступа»),
    // то ВЕСЬ модуль держит ось контура на всю ширину на всех вкладках (вердикт 13.12.2026).
    expect(isSplitWindowPath('/company')).toBe(true);
    expect(isSplitWindowPath('/company/kb')).toBe(true);
    expect(isSplitWindowPath('/company/kb/pages/123')).toBe(true);
    expect(isSplitWindowPath('/reports/shared')).toBe(true);
    expect(isSplitWindowPath('/reports/access')).toBe(true);
    expect(isSplitWindowPath('/letters')).toBe(true);
    expect(isSplitWindowPath('/settings')).toBe(true);
    expect(isSplitWindowPath('/chat')).toBe(true);
    // У «Задач» и «Проектов» появилась вкладка «Права доступа» → ось контура во всю ширину (#1961).
    expect(isSplitWindowPath('/tasks')).toBe(true);
    expect(isSplitWindowPath('/projects')).toBe(true);
    expect(isSplitWindowPath('/crm')).toBe(false);
  });

  it('«Компания»: «Отсутствия» и «База знаний» — по фичефлагам (#1097, #1239)', () => {
    const company = NAV_MODULES.find((module) => module.id === 'company')!;
    const tab = (id: string) => company.tabs.find((item) => item.id === id)!;
    const absences = tab('absences');
    expect(absences.search).toEqual({ view: 'absences' });
    expect(absences.enabled).toBe(absencesAvailable);

    vi.mocked(absencesAvailable).mockReturnValue(true);
    vi.mocked(kbAvailable).mockReturnValue(true);
    expect(visibleNavTabs(company, []).map((item) => item.id)).toEqual([
      'employees',
      'structure',
      'absences',
      'kb',
      'access',
    ]);
    expect(absences.isActive(new URLSearchParams('view=absences'), [], '/company')).toBe(true);
    expect(tab('employees').isActive(new URLSearchParams('view=absences'), [], '/company')).toBe(
      false,
    );
    // «Права доступа» раздела: остальные вкладки при tab=access неактивны.
    expect(tab('access').isActive(new URLSearchParams('tab=access'), [], '/company')).toBe(true);
    expect(tab('employees').isActive(new URLSearchParams('tab=access'), [], '/company')).toBe(
      false,
    );
    expect(absences.isActive(new URLSearchParams('view=absences&tab=access'), [], '/company')).toBe(
      false,
    );

    // Модули выключены флагами: вкладки скрыты, а ?view=absences падает на «Сотрудники».
    vi.mocked(absencesAvailable).mockReturnValue(false);
    vi.mocked(kbAvailable).mockReturnValue(false);
    expect(visibleNavTabs(company, []).map((item) => item.id)).toEqual([
      'employees',
      'structure',
      'access',
    ]);
    expect(absences.isActive(new URLSearchParams('view=absences'), [], '/company')).toBe(false);
    expect(tab('employees').isActive(new URLSearchParams('view=absences'), [], '/company')).toBe(
      true,
    );
  });
});

describe('портфели — папки журнала «Проекты» (#559)', () => {
  it('в «Автоматизации» нет раздела-портфелей: только процессы, атрибуты, реестры, права', () => {
    const automation = NAV_MODULES.find((module) => module.id === 'automation')!;
    const ids = automation.tabs.map((tab) => tab.id);
    expect(ids).not.toContain('portfolios');
    expect(ids).not.toContain('project-portfolios');
    // Подпись «Портфели» не встречается ни в одной вкладке раздела.
    expect(automation.tabs.map((tab) => tab.label)).not.toContain(ui.projects.portfoliosTitle);
  });

  it('вкладки «Схем проектов» нет — единый вход «Процессы» (#857)', () => {
    const automation = NAV_MODULES.find((module) => module.id === 'automation')!;
    expect(automation.tabs.map((tab) => tab.id)).not.toContain('project-schemas');
  });
});

/**
 * «Настройки портала» (#558, вердикт владельца 16.11.2026): разделы — вкладки
 * ТОПБАРА, а не список слева; сама страница — вне левой рейки (`rail: false`),
 * в персональном порядке и «Скрытом» не участвует.
 */
describe('реестр навигации: «Настройки портала»', () => {
  const settings = NAV_MODULES.find((module) => module.id === 'settings')!;
  const manager = [Permission.PORTAL_SETTINGS_MANAGE];

  it('страница — вне рейки, вкладки — «Хранилище», «ИИ-агент», «Файловые серверы» и «Права доступа»', () => {
    expect(settings.rail).toBe(false);
    expect(settings.to).toBe('/settings');
    expect(settings.tabs.map((tab) => tab.id)).toEqual(['storage', 'ai', 'file-servers', 'access']);
    expect(RAIL_MODULES.map((module) => module.id)).not.toContain('settings');
  });

  it('«Хранилище» — вкладка по умолчанию; access остаётся последней', () => {
    const [storage] = settings.tabs;
    const access = settings.tabs.at(-1)!;
    expect(storage!.isActive(new URLSearchParams(''), manager)).toBe(true);
    expect(storage!.isActive(new URLSearchParams('tab=access'), manager)).toBe(false);
    expect(access!.search).toEqual({ tab: 'access' });
    expect(access!.isActive(new URLSearchParams('tab=access'), manager)).toBe(true);
  });

  it('без права страницы вкладки не видны', () => {
    expect(visibleNavTabs(settings, [])).toEqual([]);
    // «ИИ-агент» дополнительно требует флаг модуля и право assistant.use —
    // в голом реестре (без состояния) вкладка скрыта.
    expect(visibleNavTabs(settings, manager)).toHaveLength(3);
  });
});
