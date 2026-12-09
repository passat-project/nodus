// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  buildDepartmentCardStats,
  type DepartmentCardStats,
} from '../lib/department-card-stats.js';
import { STRUCTURE_CARD_HEIGHT, StructureNode } from './structure-node.js';

/** Карточка подразделения (#768, пакет 16.11.2026): композиция, данные
 *  руководителя/замов/подчинённых, чип команды, футер и шеврон, плюсик,
 *  контуры маршрута и выбранной, название в две строки и бейдж
 *  «Ваше подразделение». Действий на карточке нет (#1118). */

const node = (
  id: string,
  children: DepartmentNode[] = [],
  overrides: Partial<DepartmentNode> = {},
): DepartmentNode => ({
  id,
  name: id,
  kind: 'management',
  parentId: 'root',
  headId: null,
  deputyIds: [],
  sortOrder: 0,
  isActive: true,
  headName: null,
  deputies: [],
  memberCount: 0,
  children,
  ...overrides,
});

const person = (id: string, overrides: Partial<UserListItem> = {}): UserListItem => ({
  id,
  displayName: id,
  status: 'active',
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@test.local`,
  managerId: null,
  departmentId: null,
  positionId: null,
  ...overrides,
});

const users = (): UserListItem[] => [
  person('h-bim', {
    displayName: 'Начальник Бим',
    positionName: 'Руководитель BIM',
    departmentId: 'bim',
  }),
  person('d-bim', { displayName: 'Заместитель Бим Отчество', departmentId: 'bim' }),
  person('b1', { displayName: 'Сотрудник Бим', departmentId: 'bim' }),
  person('h-lab', { displayName: 'Заведующий Лабораторией', departmentId: 'lab' }),
  person('l1', { displayName: 'Сотрудник Лаборатории', departmentId: 'lab' }),
  person('dead', { displayName: 'Уволенный', status: 'deactivated', departmentId: 'bim' }),
];

interface MountOptions {
  subject: DepartmentNode;
  mainId?: string | null;
  myDepartmentId?: string | null;
  users?: UserListItem[];
  selectedId?: string | null;
  routeIds?: string[];
  expandedIds?: string[];
  canManage?: boolean;
  visibleChildren?: boolean;
  forceNameTwo?: boolean;
  forcePositionTwo?: boolean;
  mutateStats?: (stats: Map<string, DepartmentCardStats>) => void;
}

function mount(options: MountOptions) {
  const list = options.users ?? users();
  const stats = buildDepartmentCardStats([options.subject], list, {
    mainId: options.mainId ?? null,
    activeDepartmentIds: new Set(
      (function ids(): string[] {
        const result: string[] = [];
        const walk = (item: DepartmentNode) => {
          result.push(item.id);
          item.children.forEach(walk);
        };
        walk(options.subject);
        return result;
      })(),
    ),
  });
  options.mutateStats?.(stats);
  const onSelect = vi.fn();
  const onToggle = vi.fn();
  const onCreateChild = vi.fn();
  render(
    <StructureNode
      node={options.subject}
      depth={0}
      mainId={options.mainId ?? null}
      myDepartmentId={options.myDepartmentId ?? null}
      selectedId={options.selectedId ?? null}
      routeIds={new Set(options.routeIds ?? [])}
      expandedIds={new Set(options.expandedIds ?? [])}
      canManage={options.canManage ?? false}
      childrenOf={options.visibleChildren ? (item) => item.children : () => []}
      statsById={stats}
      nodeRefs={{ current: new Map<string, HTMLDivElement>() }}
      forceNameTwo={options.forceNameTwo}
      forcePositionTwo={options.forcePositionTwo}
      onSelect={onSelect}
      onToggle={onToggle}
      onCreateChild={onCreateChild}
    />,
  );
  return { stats, onSelect, onToggle, onCreateChild };
}

const card = () => document.querySelector('[data-tree-node]') as HTMLElement;

afterEach(() => {
  cleanup();
});

describe('StructureNode: композиция карточки (#768)', () => {
  const bim = node('bim', [node('lab')], { headId: 'h-bim', deputyIds: ['d-bim'] });

  it('фиксированная высота H; ФИО и должность — в общем блоке руководителя', () => {
    mount({ subject: bim });
    expect(STRUCTURE_CARD_HEIGHT).toBe('calc(10.25rem + 64px)');
    expect(card().style.height).toContain('10.25rem');
    expect(card().style.height).toContain('64px');
    expect(screen.getByText('Начальник Бим')).toBeTruthy();
    expect(screen.getByText('Руководитель BIM')).toBeTruthy();
    expect(screen.getByText('Начальник Бим').className).toContain('line-clamp-2');
    expect(screen.getByText('Руководитель BIM').className).toContain('line-clamp-2');
  });

  it('карточка и слот — 288px, аватар руководителя — 38px (#1287)', () => {
    mount({ subject: bim });
    const slot = document.querySelector('[data-structure-slot]') as HTMLElement;
    expect(slot.className).toContain('w-72');
    expect(card().className).toContain('w-72');
    const avatar = card().querySelector('[data-slot="avatar"]') as HTMLElement;
    expect(avatar.className).toContain('size-[36px]');
    expect(avatar.className).toContain('ring-1');
  });

  it('название — одна строка по умолчанию, две при переносе, полный текст в подсказке (#1287)', () => {
    const name = 'Планово-экономический отдел перспективного развития';
    mount({ subject: node('peo', [], { name }) });
    const title = screen.getByText(name);
    expect(title.className).toContain('line-clamp-2');
    expect(title.getAttribute('data-structure-field')).toBe('name');
    expect(title.style.minHeight).toContain('--structure-name-min-h');
    expect(title.className).toContain('break-words');
    expect(title.className).not.toContain('h-[48px]');
    expect(title.getAttribute('title')).toBe(name);
  });

  it('двухстрочный режим: ФИО и должность по строкам, чип на первой строке (#1287)', () => {
    mount({ subject: bim, forceNameTwo: true, forcePositionTwo: true });
    const nameLine1 = document.querySelector('[data-head-name-line="1"]') as HTMLElement;
    const nameLine2 = document.querySelector('[data-head-name-line="2"]') as HTMLElement;
    const positionLine1 = document.querySelector('[data-position-line="1"]') as HTMLElement;
    expect(nameLine1.textContent).toBe('Начальник');
    expect(nameLine2.textContent).toBe('Бим');
    expect(positionLine1.textContent).toBe('Руководитель');
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(nameLine1);
  });

  it('кнопки действий на карточке нет ни у администратора, ни у пользователя (#1118)', () => {
    mount({ subject: bim, canManage: true });
    expect(screen.queryByRole('button', { name: ui.employees.departmentActions })).toBeNull();
    cleanup();

    mount({ subject: bim, canManage: false });
    expect(screen.queryByRole('button', { name: ui.employees.departmentActions })).toBeNull();
  });

  it('руководителя нет — подпись-фолбэк', () => {
    mount({ subject: node('build') });
    expect(screen.getByText(ui.employees.noHead)).toBeTruthy();
  });

  it('счётчик команды — на первой строке сразу после имени; в футере его нет (#1287)', () => {
    mount({ subject: bim });
    const count = screen.getByTitle(ui.employees.teamCount);
    const name = screen.getByText('Начальник Бим');
    expect(count.textContent).toContain('4');
    expect(count.getAttribute('data-team-count')).not.toBeNull();
    // Чип идёт сразу за именем, а не прижат к правому краю карточки.
    expect(count.previousElementSibling).toBe(name);
    expect(name.className).not.toContain('flex-1');
    expect(count.parentElement?.className).toContain('items-center');
    expect(count.closest('button')).not.toBeNull();
    expect(document.querySelector('[data-structure-footer]')?.contains(count)).toBe(false);
  });

  it('столбцы «Подчинённые»/«Заместители» и значения — слева, как было (#1287)', () => {
    mount({ subject: bim });
    expect(screen.getByText(ui.employees.subordinates).className).not.toContain('text-center');
    expect(screen.getByText(ui.employees.deputies).className).not.toContain('text-center');
    expect(screen.getByText('1 сотрудник').className).not.toContain('text-center');
    const deputyRow = screen.getByText('Заместитель Бим').parentElement;
    expect(deputyRow?.className).toContain('items-center');
    expect(deputyRow?.className).not.toContain('justify-center');
    expect(screen.getByText('Заместитель Бим').className).toContain('line-clamp-2');
  });

  it('столбец «Подчинённые» — всегда число с формой слова', () => {
    mount({ subject: bim });
    expect(screen.getByText('1 сотрудник')).toBeTruthy();
    cleanup();
    mount({ subject: node('empty') });
    expect(screen.getByText('0 сотрудников')).toBeTruthy();
  });

  it('заместитель: аватар и имя без отчества', () => {
    mount({ subject: bim });
    expect(screen.getByText('Заместитель Бим')).toBeTruthy();
    expect(screen.getAllByTitle('Заместитель Бим Отчество').length).toBeGreaterThan(0);
  });

  it('несколько заместителей — число с формой слова', () => {
    mount({
      subject: bim,
      mutateStats: (stats) => {
        const current = stats.get('bim')!;
        stats.set('bim', {
          ...current,
          deputies: [...current.deputies, person('d2', { displayName: 'Второй Зам' })],
        });
      },
    });
    expect(screen.getByText('2 сотрудника')).toBeTruthy();
  });

  it('футер: формы «подразделение», пара «шеврон + текст» по центру, у листа шеврона нет', () => {
    mount({ subject: node('one', [node('a')]) });
    expect(screen.getByText('1 подразделение')).toBeTruthy();
    const footer = document.querySelector('[data-structure-footer="one"]') as HTMLElement;
    expect(footer.className).toContain('justify-center');
    expect(footer.querySelector('[data-team-count]')).toBeNull();
    cleanup();
    mount({ subject: node('two', [node('a'), node('b')]) });
    expect(screen.getByText('2 подразделения')).toBeTruthy();
    cleanup();
    mount({
      subject: node('five', [node('a'), node('b'), node('c'), node('d'), node('e')]),
    });
    expect(screen.getByText('5 подразделений')).toBeTruthy();
    cleanup();
    mount({ subject: node('leaf') });
    expect(screen.getByText(ui.employees.noSubdepartments)).toBeTruthy();
    expect(document.querySelector('[data-structure-toggle]')).toBeNull();
  });

  it('шеврон: aria-expanded и заголовки сворачивания/раскрытия', () => {
    const { onToggle } = mount({ subject: bim, expandedIds: ['bim'] });
    const toggle = document.querySelector('[data-structure-toggle="bim"]') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe(ui.employees.collapseDepartment);
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith('bim');

    cleanup();
    mount({ subject: bim });
    const collapsed = document.querySelector('[data-structure-toggle="bim"]') as HTMLButtonElement;
    expect(collapsed.getAttribute('aria-expanded')).toBe('false');
    expect(collapsed.getAttribute('aria-label')).toBe(ui.employees.expandDepartment);
  });

  it('плюсик: на линии при видимых детях, вплотную у последней карточки', () => {
    const { onCreateChild } = mount({
      subject: bim,
      selectedId: 'bim',
      canManage: true,
      visibleChildren: true,
    });
    const plus = screen.getByRole('button', { name: ui.employees.addSubdepartment });
    expect(plus.getAttribute('data-plus')).toBe('line');
    fireEvent.click(plus);
    expect(onCreateChild).toHaveBeenCalledWith('bim');

    cleanup();
    mount({ subject: bim, selectedId: 'bim', canManage: true });
    expect(
      screen.getByRole('button', { name: ui.employees.addSubdepartment }).getAttribute('data-plus'),
    ).toBe('flush');

    cleanup();
    mount({ subject: bim, selectedId: 'other', canManage: true, visibleChildren: true });
    expect(screen.queryByRole('button', { name: ui.employees.addSubdepartment })).toBeNull();
  });

  it('контуры: предок — линия маршрута со свечением, выбранная — 2px с кольцом', () => {
    mount({ subject: bim, selectedId: 'lab', routeIds: ['bim', 'lab'] });
    expect(card().className).toContain('shadow-[0_0_6px_var(--glow)]');
    cleanup();

    mount({ subject: bim, selectedId: 'bim', routeIds: ['bim'] });
    expect(card().className).toContain('shadow-');
    expect(card().className).toContain('border-foreground');
    cleanup();

    mount({ subject: bim, selectedId: 'lab', routeIds: ['lab'] });
    expect(card().className).not.toContain('border-foreground');
    expect(card().className).not.toContain('shadow-');
  });

  it('главная карточка: иконка по центру первой строки, без подписи «Компания» (#1287)', () => {
    mount({ subject: bim, mainId: 'bim' });
    expect(screen.queryByText('Компания')).toBeNull();
    const icon = document.querySelector('[data-main-icon]') as HTMLElement;
    expect(icon.className).toContain('h-[24px]');
    expect(icon.className).toContain('items-center');
  });

  it('бейдж «Ваше подразделение» — только на моей карточке, верхним краем, нейтральным тоном', () => {
    mount({ subject: bim, myDepartmentId: 'bim' });
    expect(screen.getByText(ui.employees.myDepartment)).toBeTruthy();
    const badge = card().querySelector('[data-my-department]');
    expect(badge?.className).toContain('-top-2');
    // Нейтральный (не акцентный) тон — вердикт 17.11.2026.
    expect(badge?.className).toContain('bg-foreground');
    expect(badge?.className).not.toContain('bg-primary');
    cleanup();

    mount({ subject: bim, mainId: 'bim', myDepartmentId: 'bim' });
    expect(screen.getByText(ui.employees.myDepartment)).toBeTruthy();
    cleanup();

    mount({ subject: bim, myDepartmentId: null });
    expect(screen.queryByText(ui.employees.myDepartment)).toBeNull();
  });
});
