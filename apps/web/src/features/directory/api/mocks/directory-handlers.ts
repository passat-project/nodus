import { http, HttpResponse } from 'msw';
import {
  createPositionSchema,
  ErrorCode,
  listUsersQuerySchema,
  positionListQuerySchema,
  reassignPositionSchema,
  updateMyProfileSchema,
  updatePositionSchema,
  updateUserSchema,
} from '@nodus/contracts';

import {
  clearLeadershipSeats,
  demoDepartments,
  departmentOfUser,
} from '../../../../shared/mocks/data/departments.js';
import {
  demoPresence,
  demoUserCards,
  demoUserListItems,
} from '../../../../shared/mocks/data/users.js';
import { demoPositions } from '../../../../shared/mocks/data/positions.js';
import { demoRoles } from '../../../../shared/mocks/data/roles.js';
import { demoRefsForValues } from '../../../../shared/mocks/data/custom-fields-refs.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { departmentHandlers } from './department-handlers.js';
import { filterMockUsersByTree } from './directory-filter-mock.js';
import {
  applyEmployeeFieldsPatch,
  invalidCustomFieldResponse,
} from './directory-mock-custom-fields.js';
import { invitationHandlers } from './invitation-handlers.js';

/**
 * MSW-слой справочника (ADR-0001): контракты — источник формы ответов.
 * Дерево отделов и их CRUD — `department-handlers.ts` (общий concept-state
 * `departmentState`/`userState`); фильтр людей по отделу — управленческая
 * принадлежность (семантика listUsersQuerySchema.departmentId, #84/#1060);
 * юридический каталог в фильтре не участвует. Создание/правка справочников
 * живут в локальном сторе на время сессии (concept-state), zod-валидация тел —
 * схемами contracts.
 */
let departmentState = demoDepartments;
let positionState = demoPositions;
let userState = demoUserListItems;

export const directoryHandlers = [
  // Должности (#441/#433/#768, #1060): только управленческий справочник;
  // kind=legal отклоняется контрактом, как на сервере. Удаление/переназначение
  // — как на сервере.
  http.get('/api/v1/directory/positions', ({ request }) => {
    const url = new URL(request.url);
    const query = positionListQuerySchema.safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) {
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Only management positions are supported' },
        { status: 400 },
      );
    }
    return HttpResponse.json(positionState.filter((position) => position.kind === query.data.kind));
  }),
  http.post('/api/v1/directory/positions', async ({ request }) => {
    const parsed = createPositionSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Invalid position payload' },
        { status: 400 },
      );
    }
    // Дубли — как на сервере: без учёта регистра, 409 с id существующей строки.
    const name = parsed.data.name.toLocaleLowerCase('ru');
    const same = positionState.find(
      (position) =>
        position.kind === parsed.data.kind && position.name.toLocaleLowerCase('ru') === name,
    );
    if (same) {
      return HttpResponse.json(
        {
          code: 'DIRECTORY_POSITION_EXISTS',
          message: 'Position already exists',
          details: { positionId: same.id },
        },
        { status: 409 },
      );
    }
    const position = { id: crypto.randomUUID(), ...parsed.data };
    positionState = [...positionState, position];
    return HttpResponse.json(position, { status: 201 });
  }),
  http.patch('/api/v1/directory/positions/:id', async ({ params, request }) => {
    const parsed = updatePositionSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Invalid position patch' },
        { status: 400 },
      );
    }
    const current = positionState.find((position) => position.id === params.id);
    if (!current) {
      return HttpResponse.json(
        { code: 'NOT_FOUND', message: 'Position not found' },
        { status: 404 },
      );
    }
    if (parsed.data.name !== undefined) {
      const name = parsed.data.name.toLocaleLowerCase('ru');
      const same = positionState.find(
        (position) =>
          position.id !== current.id &&
          position.kind === current.kind &&
          position.name.toLocaleLowerCase('ru') === name,
      );
      if (same) {
        return HttpResponse.json(
          {
            code: 'DIRECTORY_POSITION_EXISTS',
            message: 'Position already exists',
            details: { positionId: same.id },
          },
          { status: 409 },
        );
      }
    }
    const next = { ...current, ...parsed.data };
    positionState = positionState.map((position) => (position.id === next.id ? next : position));
    return HttpResponse.json(next);
  }),
  http.post('/api/v1/directory/positions/:id/reassign', async ({ params, request }) => {
    const parsed = reassignPositionSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Invalid reassign payload' },
        { status: 400 },
      );
    }
    // Как на сервере (#768): переносятся ВСЕ держатели, включая уволенных —
    // отдельного архива должностей у уволенных нет (вердикт 13.11.2026).
    userState = userState.map((user) =>
      user.positionId === params.id ? { ...user, positionId: parsed.data.targetId } : user,
    );
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete('/api/v1/directory/positions/:id', ({ params }) => {
    const current = positionState.find((position) => position.id === params.id);
    if (!current) {
      return HttpResponse.json(
        { code: 'NOT_FOUND', message: 'Position not found' },
        { status: 404 },
      );
    }
    // Считаем ВСЕХ держателей, как сервер: уволенные тоже ссылаются на строку.
    const holders = userState.filter((user) => user.positionId === params.id).length;
    if (holders > 0) {
      return HttpResponse.json(
        {
          code: 'DIRECTORY_POSITION_IN_USE',
          message: 'Position has holders',
          details: { positionId: params.id, reason: 'holders', holders },
        },
        { status: 409 },
      );
    }
    positionState = positionState.filter((position) => position.id !== params.id);
    return new HttpResponse(null, { status: 204 });
  }),
  http.get('/api/v1/directory/users', ({ request }) => {
    const url = new URL(request.url);
    const query = listUsersQuerySchema.safeParse(Object.fromEntries(url.searchParams));
    let items = userState;
    if (query.success && query.data.departmentId) {
      const department = departmentState.find((d) => d.id === query.data.departmentId);
      if (department)
        items = items.filter((u) => departmentOfUser(u, department.kind) === department.id);
    }
    // Фильтры контракта honoured как на сервере (#723): иначе уволенный из
    // демо-справочника всплывал в пикерах, которые просят `status=active`, и в
    // поиске по ФИО отвечал кто угодно.
    if (query.success && query.data.status) {
      items = items.filter((u) => u.status === query.data.status);
    }
    if (query.success && query.data.search) {
      const needle = query.data.search.toLowerCase();
      items = items.filter((u) => `${u.displayName} ${u.email}`.toLowerCase().includes(needle));
    }
    items = filterMockUsersByTree(items, url.searchParams.get('filterTree'), getMockActor().id);
    return HttpResponse.json({ items, nextCursor: null });
  }),
  // Подразделения (#84, #946): дерево и CRUD — отдельный модуль моков,
  // состояние то же (concept-state основной сессии).
  ...departmentHandlers({
    getDepartments: () => departmentState,
    setDepartments: (next) => {
      departmentState = next;
    },
    getUsers: () => userState,
    setUsers: (next) => {
      userState = next;
    },
  }),
  http.get('/api/v1/directory/presence', () => HttpResponse.json(demoPresence)),
  /** Саморедактирование профиля (#923/#814): строгий allowlist профиля +
   *  СВОИ значения атрибутов (типы/ссылки — как сервер, 422), демо-стор
   *  мутируется на время сессии (как подразделения). */
  http.patch('/api/v1/directory/users/me', async ({ request }) => {
    const parsed = updateMyProfileSchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid profile payload' },
        { status: 400 },
      );
    const actor = getMockActor();
    const card = demoUserCards.find((u) => u.id === actor.id);
    if (!card)
      return HttpResponse.json({ code: 'NOT_FOUND', message: 'User not found' }, { status: 404 });
    const { customFields, ...fields } = parsed.data;
    // Проверяем ДО мутации: отказ не оставляет частичных правок.
    let nextCustomFields = card.customFields;
    if (customFields) {
      const { next, issues } = applyEmployeeFieldsPatch(card.customFields, customFields);
      if (issues.length > 0) return invalidCustomFieldResponse(issues);
      nextCustomFields = next;
    }
    Object.assign(card, fields, { customFields: nextCustomFields });
    card.displayName = [card.lastName, card.firstName].filter(Boolean).join(' ');
    userState = userState.map((user) =>
      user.id === actor.id ? { ...user, displayName: card.displayName } : user,
    );
    return HttpResponse.json({
      ...card,
      customFieldRefs: demoRefsForValues(card.customFields),
    });
  }),
  /** Правка карточки администратором (#923): поля + роли одной ручкой. */
  http.patch('/api/v1/directory/users/:id', async ({ params, request }) => {
    const parsed = updateUserSchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid user payload' },
        { status: 400 },
      );
    const id = String(params.id);
    const card = demoUserCards.find((u) => u.id === id);
    if (!card)
      return HttpResponse.json({ code: 'NOT_FOUND', message: 'User not found' }, { status: 404 });
    const { roleIds, customFields, ...fields } = parsed.data;
    // Кастомные атрибуты сотрудника (#814): только определения с местом
    // `bindings.employeeCard`, грамматика типа и живые ссылки — как сервер
    // (CUSTOM_FIELD_VALUE_INVALID). Проверяем ДО мутации: отказ не оставляет
    // частичных правок.
    let nextCustomFields = card.customFields;
    if (customFields) {
      const { next, issues } = applyEmployeeFieldsPatch(card.customFields, customFields);
      if (issues.length > 0) return invalidCustomFieldResponse(issues);
      nextCustomFields = next;
    }
    const previousDepartmentId = card.departmentId;
    Object.assign(card, fields, { customFields: nextCustomFields });
    card.displayName = [card.lastName, card.firstName].filter(Boolean).join(' ');
    // #946/#1032: перевод в другое подразделение снимает руководящие роли
    // старого узла — как users-transfer.ts (глава/зам живут в своём отделе).
    if (
      card.departmentId !== previousDepartmentId &&
      previousDepartmentId?.toLowerCase() !== card.departmentId?.toLowerCase()
    ) {
      departmentState = clearLeadershipSeats(departmentState, id, card.departmentId);
    }
    userState = userState.map((user) =>
      user.id === id
        ? {
            ...user,
            displayName: card.displayName,
            departmentId: card.departmentId,
            positionId: card.positionId,
          }
        : user,
    );
    if (roleIds) {
      card.roles = demoRoles
        .filter((role) => roleIds.includes(role.id))
        .map((role) => ({ id: role.id, code: role.code, name: role.name }));
    }
    return HttpResponse.json({
      ...card,
      customFieldRefs: demoRefsForValues(card.customFields),
    });
  }),
  /** Увольнение (#923): себя — отказ, как на сервере. */
  http.post('/api/v1/directory/users/:id/deactivate', ({ params }) => {
    const id = String(params.id);
    if (id === getMockActor().id)
      return HttpResponse.json(
        { code: ErrorCode.DIRECTORY_SELF_DEACTIVATE, message: 'Cannot deactivate yourself' },
        { status: 409 },
      );
    const card = demoUserCards.find((u) => u.id === id);
    if (!card)
      return HttpResponse.json({ code: 'NOT_FOUND', message: 'User not found' }, { status: 404 });
    card.status = 'deactivated';
    userState = userState.map((user) =>
      user.id === id ? { ...user, status: 'deactivated' as const } : user,
    );
    return HttpResponse.json(card);
  }),
  /** Полная карточка сотрудника (UserCard: контактный блок, даты HR) —
   *  вкладка «Профиль» карточки сотрудника. */
  http.get('/api/v1/directory/users/:id', ({ params }) => {
    const card = demoUserCards.find((u) => u.id === params.id);
    if (!card)
      return HttpResponse.json({ code: 'NOT_FOUND', message: 'User not found' }, { status: 404 });
    return HttpResponse.json({
      ...card,
      customFieldRefs: demoRefsForValues(card.customFields),
    });
  }),
  /** Возврат деактивированного сотрудника в работу (AUD-016): зеркало
   *  деактивации. Тела нет — ответ по контракту `UserCard`; повтор на уже
   *  активном сотруднике идемпотентен (та же карточка без изменений).
   *  Демо-стор мутируется на время сессии, как у отделов. */
  http.post('/api/v1/directory/users/:id/activate', ({ params }) => {
    const id = String(params.id);
    const card = demoUserCards.find((u) => u.id === id);
    if (!card)
      return HttpResponse.json({ code: 'NOT_FOUND', message: 'User not found' }, { status: 404 });
    if (card.status !== 'active') {
      card.status = 'active';
      const item = demoUserListItems.find((u) => u.id === id);
      if (item) item.status = 'active';
    }
    return HttpResponse.json(card);
  }),
  ...invitationHandlers({
    getUserState: () => userState,
    setUserState: (items) => {
      userState = items;
    },
    cards: demoUserCards,
    getDepartments: () => departmentState,
    getPositions: () => positionState,
  }),
];
