import { z } from 'zod';

import {
  Permission,
  type DepartmentNode,
  type Paginated,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';

import { defineTool } from '../tool-definition.js';
import {
  asArray,
  asTyped,
  pageItems,
  entityLink,
  finalize,
  listBlock,
  nextCursor,
  num,
  str,
} from '../projections.js';
import { directoryMeta } from './meta/directory.meta.js';

/**
 * Инструменты справочника сотрудников (#892): поиск людей, карточка,
 * оргструктура. Требуют права `directory.read` (I8): без него инструменты не
 * попадают в каталог, а API ответит 403 — двойная защита.
 */

const findInput = z.object({
  query: z.string().trim().min(1).max(128),
  departmentId: z.uuid().optional(),
  /** Фильтр статуса сотрудника (#1873): по умолчанию возвращаются только действующие (`active`);
   *  передай `deactivated`, `invited` или `all`, только если пользователь явно ищет уволенных/приглашённых. */
  status: z.enum(['active', 'deactivated', 'invited', 'all']).optional(),
  /** Токен следующей страницы из предыдущего ответа («… есть следующая страница; cursor: …»). */
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.number().int().min(1).max(20).default(10),
});

export const directoryFindUsersTool = defineTool({
  ...directoryMeta['directory.find_users'],
  id: 'directory.find_users',
  title: 'Сотрудники: поиск',
  description:
    'Поиск действующих сотрудников по имени или почте (уволенных/приглашённых — только при явном status). Отдаёт ФИО, должность, подразделение, почту и id для directory.get_user.',
  keywords: [
    'сотрудник',
    'сотрудники',
    'найти человека',
    'кто такой',
    'телефон',
    'почта',
    'добавить в проект',
    'создать задачу на сотрудника',
    'написать в личку',
    'по фамилии',
    'directory',
  ],
  module: 'directory',
  kind: 'read',
  permission: Permission.DIRECTORY_READ,
  hot: true,
  input: findInput,
  api: { method: 'GET', path: '/directory/users' },
  build: (input) => ({
    path: '/directory/users',
    query: {
      search: input.query,
      limit: String(input.limit),
      ...(input.departmentId ? { departmentId: input.departmentId } : {}),
      ...(input.status === 'all'
        ? { includeInactive: 'true' }
        : input.status
          ? { status: input.status }
          : {}),
      ...(input.cursor ? { cursor: input.cursor } : {}),
    },
  }),
  project: (data: Paginated<UserListItem>) => {
    const rows = pageItems<UserListItem>(data).map((raw) => {
      const user = asTyped<UserListItem>(raw);
      if (!user) return null;
      const id = str(user.id);
      if (!id) return null;
      return [
        str(user.displayName) ?? '—',
        str(user.positionName) ? `должность: ${str(user.positionName)}` : null,
        str(user.departmentName) ? `подразделение: ${str(user.departmentName)}` : null,
        str(user.email) ? `почта: ${str(user.email)}` : null,
        user.status === 'deactivated' ? 'уволен' : null,
        user.status === 'invited' ? 'учётка не активирована' : null,
        `id ${id}`,
      ]
        .filter(Boolean)
        .join(', ');
    });
    const cursor = nextCursor(data);
    // Ссылка «Открыть» — у карточки сотрудника (directory.get_user).
    return {
      text: finalize(
        listBlock(
          'Сотрудники',
          rows.filter((row): row is string => row !== null),
          { maxRows: 20, more: Boolean(cursor), cursor },
        ),
      ),
    };
  },
});

const getUserInput = z.object({ id: z.uuid() });

export const directoryGetUserTool = defineTool({
  ...directoryMeta['directory.get_user'],
  id: 'directory.get_user',
  title: 'Сотрудники: карточка',
  description:
    'Карточка сотрудника по id: ФИО, должности, подразделения, контакты, руководитель, город и кабинет.',
  keywords: ['сотрудник', 'карточка', 'контакты', 'руководитель', 'должность'],
  module: 'directory',
  kind: 'read',
  permission: Permission.DIRECTORY_READ,
  hot: false,
  input: getUserInput,
  api: { method: 'GET', path: '/directory/users/:id' },
  build: (input) => ({ path: `/directory/users/${input.id}` }),
  project: (data: UserCard) => {
    const user = asTyped<UserCard>(data);
    const id = str(user?.id);
    if (!user || !id) return { text: 'Сотрудник не найден или недоступен' };
    // Карточка (userCardSchema) отдаёт контакты и id оргструктуры, но НЕ
    // названия подразделения/должности — их даёт список сотрудников (там
    // поля денормализованы). Вместо пустых «—» — id и подсказка, где взять
    // названия (иначе модель уверенно сообщала бы «должность неизвестна»).
    const org = [
      `подразделение ${str(user.departmentId) ?? '—'}`,
      `должность ${str(user.positionId) ?? '—'}`,
      `руководитель ${str(user.managerId) ?? '—'}`,
    ].join(', ');
    const displayName = str(user.displayName) ?? '—';
    const lines = [
      `${displayName} (id ${id})`,
      `Почта: ${str(user.email) ?? '—'}`,
      `Телефон: ${str(user.mobilePhone) ?? '—'}`,
      `Город / кабинет: ${str(user.city) ?? '—'}${str(user.officeLocation) ? `, ${str(user.officeLocation)}` : ''}`,
      `Статус: ${user.status === 'deactivated' ? 'уволен' : user.status === 'invited' ? 'приглашён, учётка не активирована' : 'работает'}`,
      `Оргструктура (id): ${org}. Названия — в списке сотрудников (поиск по ФИО).`,
    ];
    return {
      text: finalize(lines.join('\n')),
      entity: entityLink('employee', id, str(user.displayName) ?? 'Сотрудник'),
    };
  },
});

const departmentsInput = z.object({
  limit: z.number().int().min(1).max(80).default(60),
});

/** Плоский обход дерева подразделений с отступами. */
function walkDepartments(nodes: unknown[], depth: number, out: string[], limit: number): void {
  for (const raw of nodes) {
    if (out.length >= limit) return;
    const node = asTyped<DepartmentNode>(raw);
    if (!node) continue;
    const name = str(node.name) ?? '—';
    // Контракт DepartmentNode: `headName`/`memberCount`. Алиасов `head`/
    // `employeesCount` API не отдаёт — прежние ветки молча давали пусто.
    const head = node.headName ? node.headName : null;
    const employees = num(node.memberCount);
    out.push(
      `${'  '.repeat(Math.min(depth, 6))}${name}${head ? ` (руководитель: ${head})` : ''}${employees !== null ? ` — сотрудников ${employees}` : ''}`,
    );
    walkDepartments(asArray(node.children), depth + 1, out, limit);
  }
}

export const directoryDepartmentsTool = defineTool({
  ...directoryMeta['directory.departments'],
  id: 'directory.departments',
  title: 'Сотрудники: оргструктура',
  description: 'Дерево управленческих подразделений с руководителями и числом сотрудников.',
  keywords: [
    'оргструктура',
    'подразделения',
    'отделы',
    'руководители',
    'структура компании',
    'departments',
  ],
  module: 'directory',
  kind: 'read',
  permission: Permission.DIRECTORY_READ,
  hot: true,
  input: departmentsInput,
  api: { method: 'GET', path: '/directory/departments/tree' },
  build: () => ({
    path: '/directory/departments/tree',
    query: { kind: 'management' },
  }),
  project: (data: DepartmentNode[], input) => {
    const out: string[] = [];
    walkDepartments(asArray(data), 0, out, input.limit);
    if (out.length === 0) return { text: 'Оргструктура пуста или недоступна' };
    return {
      text: finalize(['Подразделения (управленческая структура):', ...out].join('\n')),
    };
  },
});

export const directoryTools = [
  directoryFindUsersTool,
  directoryGetUserTool,
  directoryDepartmentsTool,
];
