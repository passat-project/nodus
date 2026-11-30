import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  customFieldDefinitionSchema,
  customFieldUsageSchema,
  ErrorCode,
  userCardSchema,
  type CustomFieldDefinition,
  type UserCard,
} from '@nodus/contracts';

import { setupRolesFixture, type RoleUser } from './roles-fixtures.js';

/**
 * #814: атрибуты модуля «Сотрудники» на боевом пути. Проверяется то, что не
 * покрыто unit-тестами: карточка отдаёт `customFields`, патч идёт под локом
 * реестра и строки (два параллельных PATCH не теряют ключи), сотрудник правит
 * СВОИ значения через `/me` (чужие — только `directory.manage`), удаление
 * определения чистит значения событием, usage считает карточки. Пользователи —
 * общая фикстура ролей: manager (custom_field.manage), directory
 * (directory.manage), employee (только directory.read).
 */
describe('Атрибуты сотрудника (#814)', () => {
  let f: Awaited<ReturnType<typeof setupRolesFixture>>;
  const fieldIds: string[] = [];

  const createEmployeeField = async (name: string, type = 'text') => {
    const response = await f.api(f.users.manager, 'POST', '/custom-fields/definitions', {
      body: { type, name: `${name} ${f.runId}`, isEmployee: true },
      key: randomUUID(),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const definition = customFieldDefinitionSchema.parse(await response.json());
    expect(definition.isEmployee).toBe(true);
    expect(definition.bindings.processTypeIds).toEqual([]);
    fieldIds.push(definition.id);
    return definition;
  };

  const patchCard = async (actor: RoleUser, userId: string, body: Record<string, unknown>) => {
    const response = await f.api(actor, 'PATCH', `/directory/users/${userId}`, {
      body,
      key: randomUUID(),
    });
    return { status: response.status, body: await response.json() };
  };

  const readCard = async (actor: RoleUser, userId: string): Promise<UserCard> => {
    const response = await f.api(actor, 'GET', `/directory/users/${userId}`);
    expect(response.status).toBe(200);
    return userCardSchema.parse(await response.json());
  };

  const waitForCard = async (
    actor: RoleUser,
    userId: string,
    predicate: (card: UserCard) => boolean,
  ): Promise<UserCard> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const card = await readCard(actor, userId);
      if (predicate(card) || Date.now() > deadline) return card;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };

  beforeAll(async () => {
    f = await setupRolesFixture();
  });

  afterAll(async () => {
    if (f) {
      await f.prisma.event.deleteMany({
        where: { aggregateType: 'field_definition', aggregateId: { in: fieldIds } },
      });
      await f.prisma.fieldDefinition.deleteMany({ where: { id: { in: fieldIds } } });
      await f.cleanup();
    }
  });

  it('админ заполняет атрибут карточки; значение видят все, пустое — «не задано»', async () => {
    const field = await createEmployeeField('Юридическая должность');
    const other = await createEmployeeField('Юридическое подразделение');

    const patched = await patchCard(f.users.directory, f.users.employee.id, {
      customFields: { [field.id]: 'Ведущий юрист' },
    });
    expect(patched.status).toBe(200);
    const patchedCard = userCardSchema.parse(patched.body);
    expect(patchedCard.customFields[field.id]).toBe('Ведущий юрист');

    // Обычный сотрудник значение видит (directory.read), но не правит.
    const asEmployee = await readCard(f.users.employee, f.users.employee.id);
    expect(asEmployee.customFields[field.id]).toBe('Ведущий юрист');
    expect(asEmployee.customFields[other.id]).toBeUndefined();

    const denied = await patchCard(f.users.employee, f.users.employee.id, {
      customFields: { [field.id]: 'Главный юрист' },
    });
    expect(denied.status).toBe(403);
  });

  it('ссылки значений гидрируются именами; сотрудник правит свои значения через /me', async () => {
    const colleague = await createEmployeeField('Куратор', 'user');
    const patched = await patchCard(f.users.directory, f.users.employee.id, {
      customFields: { [colleague.id]: f.users.limited.id },
    });
    expect(patched.status).toBe(200);

    const card = await readCard(f.users.employee, f.users.employee.id);
    const ref = card.customFieldRefs?.find((entry) => entry.id === f.users.limited.id);
    expect(ref?.name).toBe(f.users.limited.displayName);

    // Своё значение — через /me (#814, решение 27.11): PATCH 200 и GET видит.
    const own = await createEmployeeField('Своё значение');
    const self = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { customFields: { [own.id]: 'Своё' } },
      key: randomUUID(),
    });
    expect(self.status, await self.clone().text()).toBe(200);
    expect(userCardSchema.parse(await self.json()).customFields[own.id]).toBe('Своё');
    expect((await readCard(f.users.employee, f.users.employee.id)).customFields[own.id]).toBe(
      'Своё',
    );
  });

  it('/me: чужие значения — 403, невалидные — 422, без customFields — как раньше', async () => {
    const field = await createEmployeeField('Своё числовое', 'number');

    // Чужая карточка — по-прежнему только directory.manage.
    const denied = await patchCard(f.users.employee, f.users.limited.id, {
      customFields: { [field.id]: 1 },
    });
    expect(denied.status).toBe(403);
    const foreign = await f.api(
      f.users.employee,
      'PATCH',
      `/directory/users/${f.users.limited.id}`,
      {
        body: { customFields: { [field.id]: 1 } },
        key: randomUUID(),
      },
    );
    expect(foreign.status).toBe(403);

    // Неверное значение и чужой ключ — 422 с issues (реестр — единственный валидатор).
    const invalid = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { customFields: { [field.id]: 'не число' } },
      key: randomUUID(),
    });
    expect(invalid.status).toBe(422);
    const unknown = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { customFields: { [randomUUID()]: 1 } },
      key: randomUUID(),
    });
    expect(unknown.status).toBe(422);

    // /me без атрибутов работает как раньше (контактный блок).
    const plain = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { city: 'Минск' },
      key: randomUUID(),
    });
    expect(plain.status).toBe(200);
    expect(userCardSchema.parse(await plain.json()).city).toBe('Минск');
  });

  it('/me: ссылка-сотрудник гидрируется именем, null удаляет ключ (#814)', async () => {
    const curator = await createEmployeeField('Свой куратор', 'user');
    const set = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { customFields: { [curator.id]: f.users.limited.id } },
      key: randomUUID(),
    });
    expect(set.status, await set.clone().text()).toBe(200);
    const setCard = userCardSchema.parse(await set.json());
    const ref = setCard.customFieldRefs?.find((entry) => entry.id === f.users.limited.id);
    expect(ref?.name).toBe(f.users.limited.displayName);

    const cleared = await f.api(f.users.employee, 'PATCH', '/directory/users/me', {
      body: { customFields: { [curator.id]: null } },
      key: randomUUID(),
    });
    expect(cleared.status).toBe(200);
    expect(userCardSchema.parse(await cleared.json()).customFields[curator.id]).toBeUndefined();
    expect((await readCard(f.users.employee, f.users.employee.id)).customFields[curator.id]).toBe(
      undefined,
    );
  });

  it('два параллельных PATCH разными ключами не теряют значения', async () => {
    const first = await createEmployeeField('Атрибут А');
    const second = await createEmployeeField('Атрибут Б');

    const [a, b] = await Promise.all([
      patchCard(f.users.directory, f.users.employee.id, {
        customFields: { [first.id]: 'Значение А' },
      }),
      patchCard(f.users.directory, f.users.employee.id, {
        customFields: { [second.id]: 'Значение Б' },
      }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const card = await readCard(f.users.directory, f.users.employee.id);
    expect(card.customFields[first.id]).toBe('Значение А');
    expect(card.customFields[second.id]).toBe('Значение Б');
  });

  it('usage считает карточки, удаление определения чистит значения', async () => {
    const field = await createEmployeeField('Кадровое поле');
    await patchCard(f.users.directory, f.users.employee.id, {
      customFields: { [field.id]: 'Значение' },
    });

    const usage = await f.api(
      f.users.manager,
      'GET',
      `/custom-fields/definitions/${field.id}/usage`,
    );
    expect(usage.status).toBe(200);
    expect(customFieldUsageSchema.parse(await usage.json()).values.employee).toBe(1);

    const removed = await f.api(
      f.users.manager,
      'DELETE',
      `/custom-fields/definitions/${field.id}`,
      { key: randomUUID() },
    );
    expect(removed.status).toBe(204);

    // Уборка — событием outbox: ждём, пока ключ исчезнет из карточки.
    const card = await waitForCard(
      f.users.employee,
      f.users.employee.id,
      (current) => current.customFields[field.id] === undefined,
    );
    expect(card.customFields[field.id]).toBeUndefined();
  });

  it('атрибут сотрудника нельзя привязать к типу — 422', async () => {
    const field = await createEmployeeField('Без привязок');
    const response = await f.api(
      f.users.manager,
      'PUT',
      `/custom-fields/definitions/${field.id}/bindings/process-type/${randomUUID()}`,
      { key: randomUUID() },
    );
    expect(response.status).toBe(422);
    expect(((await response.json()) as { code: string }).code).toBe(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
    );
  });

  it('реестр сотрудников в API: фильтр module=employee', async () => {
    const field = await createEmployeeField('Фильтр сотрудников');
    const response = await f.api(
      f.users.manager,
      'GET',
      '/custom-fields/definitions?module=employee',
    );
    expect(response.status).toBe(200);
    const items = (await response.json()) as CustomFieldDefinition[];
    expect(items.some((entry) => entry.id === field.id)).toBe(true);
    expect(items.every((entry) => entry.isEmployee)).toBe(true);
  });
});

describe('Атрибуты сотрудника: гонки и ошибки значений (#814)', () => {
  let f: Awaited<ReturnType<typeof setupRolesFixture>>;
  const fieldIds: string[] = [];

  const createEmployeeField = async (name: string, type = 'text') => {
    const response = await f.api(f.users.manager, 'POST', '/custom-fields/definitions', {
      body: { type, name: `${name} ${f.runId}`, isEmployee: true },
      key: randomUUID(),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const definition = customFieldDefinitionSchema.parse(await response.json());
    fieldIds.push(definition.id);
    return definition;
  };

  const patchCard = async (userId: string, body: Record<string, unknown>) => {
    const response = await f.api(f.users.directory, 'PATCH', `/directory/users/${userId}`, {
      body,
      key: randomUUID(),
    });
    return { status: response.status, body: await response.json() };
  };

  const readCard = async (userId: string) => {
    const response = await f.api(f.users.employee, 'GET', `/directory/users/${userId}`);
    expect(response.status).toBe(200);
    return userCardSchema.parse(await response.json());
  };

  beforeAll(async () => {
    f = await setupRolesFixture();
  });

  afterAll(async () => {
    if (f) {
      await f.prisma.event.deleteMany({
        where: { aggregateType: 'field_definition', aggregateId: { in: fieldIds } },
      });
      await f.prisma.fieldDefinition.deleteMany({ where: { id: { in: fieldIds } } });
      await f.cleanup();
    }
  });

  it('неизвестный ключ и неверный тип значения — 422 с issues', async () => {
    const numberField = await createEmployeeField('Числовое поле', 'number');
    const unknown = await patchCard(f.users.employee.id, {
      customFields: { [randomUUID()]: 'Значение' },
    });
    expect(unknown.status).toBe(422);
    expect(
      (unknown.body as { details: { issues: { reason: string }[] } }).details.issues[0]?.reason,
    ).toBe('unknown');

    const invalid = await patchCard(f.users.employee.id, {
      customFields: { [numberField.id]: 'не число' },
    });
    expect(invalid.status).toBe(422);
  });

  it('PATCH параллельно с удалением определения не оставляет осиротевший ключ', async () => {
    const field = await createEmployeeField('Гонка с удалением');
    await patchCard(f.users.employee.id, { customFields: { [field.id]: 'Старое' } });

    const [patched, removed] = await Promise.all([
      patchCard(f.users.employee.id, { customFields: { [field.id]: 'Новое' } }),
      f.api(f.users.manager, 'DELETE', `/custom-fields/definitions/${field.id}`, {
        key: randomUUID(),
      }),
    ]);
    // Либо PATCH отвергнут удалённым определением, либо прошёл и убран событием.
    expect([200, 422]).toContain(patched.status);
    expect(removed.status).toBe(204);

    const deadline = Date.now() + 10_000;
    let card = await readCard(f.users.employee.id);
    while (card.customFields[field.id] !== undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      card = await readCard(f.users.employee.id);
    }
    expect(card.customFields[field.id]).toBeUndefined();
  });
});
