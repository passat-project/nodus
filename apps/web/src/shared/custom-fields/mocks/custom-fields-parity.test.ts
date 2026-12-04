// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode, Permission, creationSlots } from '@nodus/contracts';
import { setupServer } from 'msw/node';

import { useAuthStore } from '../../auth-store.js';
import { demoFieldById, demoCustomFieldDefinitions } from '../../mocks/data/custom-fields.js';
import { demoUserCards } from '../../mocks/data/users.js';
import { fieldIds } from '../../mocks/data/field-ids.js';
import { creationFormOf, mockTypes } from '../../mocks/data/process-types-store.js';
import { customFieldsHandlers } from './custom-fields-handlers.js';

/**
 * Паритет мок-реестра с сервером (#655, бэклог #631): глобальная переменная
 * не принимает привязок, PATCH проверяет справочник/валюту настроек,
 * умолчание и глобальное значение проходят ссылочную проверку, а zod-провал
 * тела — 400, не 422.
 */
const server = setupServer(...customFieldsHandlers);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: null,
    user: {
      id: '99999999-9999-4999-8999-999999999999',
      email: 'admin@nodus.by',
      displayName: 'Администратор',
      permissions: [Permission.CUSTOM_FIELD_MANAGE, Permission.DICTIONARY_MANAGE],
    },
  });
});

const json = (method: string, body?: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const definitionUrl = (id: string) => `/api/v1/custom-fields/definitions/${id}`;

async function codeOf(res: Response): Promise<string> {
  return ((await res.json()) as { code: string }).code;
}

/** Живой тип задачи демо-каталога — цель привязки в паритетных кейсах. */
const TASK_TYPE = mockTypes.find((type) => type.category === 'task' && !type.archivedAt)!.id;

describe('паритет мока реестра с сервером (#655)', () => {
  it('глобальная переменная с привязками при создании — 422, как сервер', async () => {
    const res = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Переменная ${crypto.randomUUID()}`,
        isCompany: true,
        bindings: {
          processTypeIds: [TASK_TYPE],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: false,
        },
      }),
    );
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe(ErrorCode.CUSTOM_FIELD_BINDING_INVALID);
  });

  it('PATCH проверяет settings.dictionaryId — 400 VALIDATION_FAILED', async () => {
    const field = demoCustomFieldDefinitions.find((entry) => entry.type === 'enum')!;
    const res = await fetch(
      definitionUrl(field.id),
      json('PATCH', {
        settings: { dictionaryId: '00000000-0000-4000-8000-00000000dead' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe(ErrorCode.VALIDATION_FAILED);
    // Отказ не оставил частичной правки.
    expect(demoFieldById(field.id)?.settings.dictionaryId).toBe(field.settings.dictionaryId);
  });

  it('статическое умолчание с несуществующим вариантом — 422 (ссылочная проверка)', async () => {
    const field = demoCustomFieldDefinitions.find(
      (entry) => entry.type === 'enum' || entry.type === 'multienum',
    )!;
    const value =
      field.type === 'multienum'
        ? ['00000000-0000-4000-8000-00000000dead']
        : '00000000-0000-4000-8000-00000000dead';
    const res = await fetch(
      definitionUrl(field.id),
      json('PATCH', { defaultValue: { kind: 'static', value } }),
    );
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe(ErrorCode.CUSTOM_FIELD_VALUE_INVALID);
  });

  it('глобальное значение-ссылка на запись — 422 not_found (без актёра)', async () => {
    const created = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'task',
        name: `Задача компании ${crypto.randomUUID()}`,
        isCompany: true,
      }),
    );
    expect(created.status, await created.clone().text()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const res = await fetch(
      `${definitionUrl(id)}/company-value`,
      json('PUT', { value: '00000000-0000-4000-8000-00000000beef' }),
    );
    expect(res.status).toBe(422);
    const error = (await res.json()) as { details: { issues: { reason: string }[] } };
    expect(error.details.issues[0]?.reason).toBe('not_found');
  });

  it('zod-провал PATCH — 400, не 422', async () => {
    const field = demoCustomFieldDefinitions[0]!;
    const res = await fetch(definitionUrl(field.id), json('PATCH', { type: 'нет-такого' }));
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('удаление атрибута чистит слот cf.<id> из формы создания маршрута', async () => {
    // «Дата переработки» стоит required-слотом в форме создания «Переработки».
    const id = fieldIds.overtimeDate;
    expect(demoFieldById(id)).toBeTruthy();
    const res = await fetch(definitionUrl(id), { method: 'DELETE' });
    expect(res.status).toBe(204);
    const keys = mockTypes.flatMap((type) =>
      creationSlots(creationFormOf(type)).map((slot) => slot.key),
    );
    expect(keys).not.toContain(`cf.${id}`);
  });
});

describe('паритет мока: «Карточка сотрудника» (#814)', () => {
  it('создание с галочкой карточки — 201, employeeCard в bindings', async () => {
    const res = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `ЮР-должность ${crypto.randomUUID()}`,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const created = (await res.json()) as {
      isCompany: boolean;
      bindings: { processTypeIds: string[]; employeeCard: boolean };
    };
    expect(created.bindings.employeeCard).toBe(true);
    expect(created.isCompany).toBe(false);
    expect(created.bindings.processTypeIds).toEqual([]);
  });

  it('обязательный при приглашении: только вместе с карточкой', async () => {
    const ok = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Обязательный ${crypto.randomUUID()}`,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
        requiredOnInvite: true,
      }),
    );
    expect(ok.status, await ok.clone().text()).toBe(201);
    expect(((await ok.json()) as { requiredOnInvite: boolean }).requiredOnInvite).toBe(true);

    const bad = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Без карточки ${crypto.randomUUID().slice(0, 8)}`,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: false,
        },
        requiredOnInvite: true,
      }),
    );
    expect(bad.status).toBe(422);
    expect(await codeOf(bad)).toBe(ErrorCode.CUSTOM_FIELD_BINDING_INVALID);
  });

  it('карточка + тип задачи — 201: один атрибут в двух местах', async () => {
    const res = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Договор и карточка ${crypto.randomUUID()}`,
        bindings: {
          processTypeIds: [TASK_TYPE],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const created = (await res.json()) as {
      bindings: { processTypeIds: string[]; employeeCard: boolean };
    };
    expect(created.bindings.employeeCard).toBe(true);
    expect(created.bindings.processTypeIds).toEqual([TASK_TYPE]);
  });

  it('счётчик в карточке сотрудника — 422 VALIDATION_FAILED reason employee_counter', async () => {
    const counter = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'counter',
        name: `Счётчик сотрудника ${crypto.randomUUID()}`,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      }),
    );
    expect(counter.status).toBe(422);
    expect(await codeOf(counter)).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('глобальная переменная + карточка — 422 CUSTOM_FIELD_BINDING_INVALID', async () => {
    const res = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Глобальная и карточка ${crypto.randomUUID()}`,
        isCompany: true,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      }),
    );
    expect(res.status).toBe(422);
    expect(await codeOf(res)).toBe(ErrorCode.CUSTOM_FIELD_BINDING_INVALID);
  });

  it('PATCH снимает и ставит галочку карточки через bindings', async () => {
    const field = demoCustomFieldDefinitions.find((entry) => entry.bindings.employeeCard)!;
    const off = await fetch(
      definitionUrl(field.id),
      json('PATCH', {
        bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
      }),
    );
    expect(off.status, await off.clone().text()).toBe(200);
    expect(
      ((await off.json()) as { bindings: { employeeCard: boolean } }).bindings.employeeCard,
    ).toBe(false);

    const on = await fetch(
      definitionUrl(field.id),
      json('PATCH', {
        bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
      }),
    );
    expect(on.status).toBe(200);
    expect(
      ((await on.json()) as { bindings: { employeeCard: boolean } }).bindings.employeeCard,
    ).toBe(true);
  });

  it('фильтр module=employee: комбинированный атрибут тоже виден', async () => {
    const created = await fetch(
      '/api/v1/custom-fields/definitions',
      json('POST', {
        type: 'text',
        name: `Фильтр карточки ${crypto.randomUUID()}`,
        bindings: {
          processTypeIds: [TASK_TYPE],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      }),
    );
    expect(created.status).toBe(201);
    const field = (await created.json()) as { id: string };
    const res = await fetch('/api/v1/custom-fields/definitions?module=employee');
    const items = (await res.json()) as { id: string }[];
    expect(items.some((entry) => entry.id === field.id)).toBe(true);
    const tasks = await fetch('/api/v1/custom-fields/definitions?module=task');
    const taskItems = (await tasks.json()) as { id: string }[];
    expect(taskItems.some((entry) => entry.id === field.id)).toBe(true);
  });

  it('usage считает карточки сотрудников, удаление чистит их значения', async () => {
    const field = demoCustomFieldDefinitions.find(
      (entry) => entry.bindings.employeeCard && entry.type === 'text',
    )!;
    const holders = demoUserCards.filter(
      (card) => card.customFields[field.id] !== undefined,
    ).length;
    expect(holders).toBeGreaterThan(0);

    const usage = await fetch(`${definitionUrl(field.id)}/usage`);
    const aggregate = (await usage.json()) as { values: { employee: number } };
    expect(aggregate.values.employee).toBe(holders);

    const removed = await fetch(definitionUrl(field.id), { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(demoUserCards.some((card) => card.customFields[field.id] !== undefined)).toBe(false);
  });
});
