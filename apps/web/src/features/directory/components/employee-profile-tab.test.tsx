// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SystemRole,
  ui,
  type CustomFieldDefinition,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';

import { demoUserCards, demoUserListItems } from '../../../shared/mocks/data/users.js';
import { stubLoadedImage } from '../../../test/stub-loaded-image.js';
import { EmployeeProfileTab } from './employee-profile-tab.js';

/**
 * Левая зона профиля (#923): заголовки «Информация о сотруднике» и
 * «Подчинённые» тем же стилем, подчинённые — сетка с переходом в карточку,
 * камера аватара только на своей карточке. Кнопки правки/действий живут в
 * нижней полосе карточки — их покрывает `employee-actions-menu.test.tsx`.
 */

const openCard = vi.hoisted(() => vi.fn());

vi.mock('../api/directory-api.js', () => ({
  useSetMyAvatar: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveMyAvatar: () => ({ mutate: vi.fn() }),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCard }));

vi.mock('../../../shared/ui/entity-fields.js', () => ({
  EntityFields: () => <div>поля профиля</div>,
  // Блок кастомных атрибутов использует тот же примитив строки поля.
  FieldRow: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      {children}
    </div>
  ),
}));

/** Реестр атрибутов сотрудников (#814): блок читает определения запросом. */
const customFieldsState = vi.hoisted(() => ({
  definitions: [] as CustomFieldDefinition[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: customFieldsState.definitions,
    isLoading: customFieldsState.isLoading,
    isError: customFieldsState.isError,
    refetch: customFieldsState.refetch,
  }),
}));

const employeeField = (id: string, name: string): CustomFieldDefinition => ({
  id,
  number: 1,
  type: 'text',
  name,
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: true,
  },
  sortOrder: 0,
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
});

const card = demoUserCards.find((entry) => entry.status === 'active') as UserCard;
const listItemOf = (id: string): UserListItem =>
  demoUserListItems.find((item) => item.id === id) as UserListItem;
const subordinates: UserListItem[] = [
  {
    ...listItemOf(card.id),
    id: 'sub-1',
    displayName: 'Первый Подчинённый',
    positionName: 'Инженер',
  },
  { ...listItemOf(card.id), id: 'sub-2', displayName: 'Второй Подчинённый', positionName: null },
];

function renderTab(
  options: {
    canEditAvatar?: boolean;
    subordinates?: UserListItem[];
    deputyIds?: ReadonlySet<string>;
    card?: UserCard;
  } = {},
) {
  return render(
    <EmployeeProfileTab
      card={options.card ?? card}
      listItem={listItemOf(card.id)}
      manager={undefined}
      subordinates={options.subordinates ?? []}
      deputyIds={options.deputyIds}
      presenceStatus="offline"
      canEditAvatar={options.canEditAvatar ?? false}
    />,
  );
}

beforeEach(() => {
  customFieldsState.definitions = [];
  customFieldsState.isLoading = false;
  customFieldsState.isError = false;
});

afterEach(cleanup);

describe('EmployeeProfileTab: секции и подчинённые (#923)', () => {
  it('заголовок «Информация о сотруднике» над полями и «Подчинённые» со счётчиком', () => {
    renderTab({ subordinates });
    expect(screen.getByRole('heading', { name: ui.employees.profileInfo })).not.toBeNull();
    expect(screen.getByText('поля профиля')).not.toBeNull();
    const heading = screen.getByRole('heading', { name: new RegExp(ui.employees.subordinates) });
    expect(heading.textContent).toContain('2');
  });

  it('подчинённый открывается в стек карточек, должность не теряется', () => {
    renderTab({ subordinates });
    fireEvent.click(screen.getByText('Первый Подчинённый'));
    expect(openCard).toHaveBeenCalledWith({ kind: 'employee', id: 'sub-1' });
    expect(screen.getByText('Инженер')).not.toBeNull();
  });

  it('пусто — одна строка «пусто», без сетки-мусора', () => {
    renderTab();
    expect(screen.getByText(ui.common.empty)).not.toBeNull();
  });

  it('подчинённый с загруженным фото рендерит фото, а не инициалы (#923)', () => {
    const restore = stubLoadedImage();
    try {
      const withPhoto = [{ ...subordinates[0]!, avatarUrl: '/files/avatar/content' }];
      const { container } = renderTab({ subordinates: withPhoto });
      expect(container.querySelector('img')?.getAttribute('src')).toBe('/files/avatar/content');
    } finally {
      restore();
    }
  });

  it('заместитель подразделения главы помечен в строке (#923)', () => {
    renderTab({ subordinates, deputyIds: new Set(['sub-2']) });
    expect(screen.getByText(ui.employees.deputyBadge)).not.toBeNull();
    // Метка одна — у прямого подчинённого её нет.
    expect(screen.getAllByText(ui.employees.deputyBadge)).toHaveLength(1);
  });

  it('камера аватара — только на своей карточке', () => {
    const { rerender } = renderTab({ canEditAvatar: false });
    expect(screen.queryByRole('button', { name: ui.common.avatarChange })).toBeNull();
    rerender(
      <EmployeeProfileTab
        card={{ ...card, avatarUrl: null }}
        listItem={listItemOf(card.id)}
        manager={undefined}
        subordinates={[]}
        presenceStatus="offline"
        canEditAvatar
      />,
    );
    expect(screen.getByRole('button', { name: ui.common.avatarUpload })).not.toBeNull();
  });

  it('«Администратор» — подписью под presence-чипом (#923)', () => {
    const { rerender } = renderTab();
    expect(screen.queryByText(ui.employees.adminBadge)).toBeNull();
    rerender(
      <EmployeeProfileTab
        card={{
          ...card,
          roles: [{ id: 'role-admin', code: SystemRole.ADMIN, name: 'Администратор' }],
        }}
        listItem={listItemOf(card.id)}
        manager={undefined}
        subordinates={[]}
        presenceStatus="online"
      />,
    );
    expect(screen.getByText(ui.employees.adminBadge)).not.toBeNull();
    // Подпись живёт у presence-чипа под фото, статус кадров не задет.
    expect(screen.getByText(ui.common.online)).not.toBeNull();
  });

  it('presence-чип показывает «отошёл» для статуса away (#772)', () => {
    render(
      <EmployeeProfileTab
        card={card}
        listItem={listItemOf(card.id)}
        manager={undefined}
        subordinates={[]}
        presenceStatus="away"
      />,
    );
    expect(screen.getByText(ui.common.away)).not.toBeNull();
    expect(ui.common.away).toBe('отошёл');
  });

  it('кастомные атрибуты (#814): группа внизу, значения видны, пустые — «Не задано»', () => {
    customFieldsState.definitions = [
      employeeField('cf-1', 'Юридическая должность'),
      employeeField('cf-2', 'Юридическое подразделение'),
    ];
    renderTab({
      card: { ...card, customFields: { 'cf-1': 'Ведущий юрист' } },
      subordinates,
    });
    expect(screen.getByText(ui.employees.customAttributes)).not.toBeNull();
    expect(screen.getByText('Ведущий юрист')).not.toBeNull();
    // Пустое значение не прячется: «Не задано» видно всем (ответ В1).
    expect(screen.getAllByText(ui.customFields.value.empty).length).toBeGreaterThan(0);
  });

  it('кастомные атрибуты (#814): нет определений — группы нет', () => {
    renderTab();
    expect(screen.queryByText(ui.employees.customAttributes)).toBeNull();
  });
});
