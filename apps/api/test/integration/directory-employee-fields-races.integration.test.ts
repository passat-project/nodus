import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customFieldDefinitionSchema, userCardSchema } from '@nodus/contracts';

import { setupRolesFixture } from './roles-fixtures.js';

/**
 * #814: гонки и ошибки значений атрибутов карточки сотрудника — неизвестный
 * ключ/неверный тип (422 с issues) и PATCH параллельно с удалением
 * определения (осиротевший ключ убирается событием). Вынесено из
 * directory-employee-fields.integration.test.ts ради лимита строк (I5).
 */
describe('Атрибуты сотрудника: гонки и ошибки значений (#814)', () => {
  let f: Awaited<ReturnType<typeof setupRolesFixture>>;
  const fieldIds: string[] = [];

  const createEmployeeField = async (name: string, type = 'text') => {
    const response = await f.api(f.users.manager, 'POST', '/custom-fields/definitions', {
      body: {
        type,
        name: `${name} ${f.runId}`,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: true,
        },
      },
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
