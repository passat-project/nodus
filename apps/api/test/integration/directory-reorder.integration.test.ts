import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiErrorResponseSchema, departmentNodeSchema, ErrorCode } from '@nodus/contracts';

import { managementParentId, type DirectoryApi } from './departments-fixtures.js';
import { setupRolesFixture } from './roles-fixtures.js';

/**
 * Интеграционная проверка перестановки и колонок гребёнки (#1483):
 * `PATCH /directory/departments/reorder` сохраняет `sortOrder` и `layoutColumn`,
 * пишет outbox-событие, поддерживает `Idempotency-Key`, проверяет `directory.manage`
 * и принадлежность к `parentId`, а перенос к другому родителю сбрасывает `layoutColumn`.
 */
describe('оргструктура: перестановка и колонки гребёнки (#1483)', () => {
  let f: Awaited<ReturnType<typeof setupRolesFixture>>;
  const departmentIds: string[] = [];

  const patch = (path: string, body: unknown) =>
    f.api(f.users.directory, 'PATCH', path, { body, key: randomUUID() });

  const createDepartment = async (body: Record<string, unknown>) => {
    const parentId =
      body.parentId == null
        ? await managementParentId(f.api as unknown as DirectoryApi, f.users.directory)
        : body.parentId;
    const response = await f.api(f.users.directory, 'POST', '/directory/departments', {
      body: { ...body, parentId },
      key: randomUUID(),
    });
    expect(response.status).toBe(201);
    const node = departmentNodeSchema.parse(await response.json());
    departmentIds.push(node.id);
    return node;
  };

  const lastEventPayload = async (aggregateType: string, aggregateId: string, type: string) => {
    const event = await f.prisma.event.findFirst({
      where: { aggregateType, aggregateId, type },
      orderBy: { seq: 'desc' },
    });
    return (event?.payload ?? {}) as Record<string, unknown>;
  };

  beforeAll(async () => {
    f = await setupRolesFixture();
  });

  afterAll(async () => {
    await f.prisma.event.deleteMany({
      where: { aggregateType: 'department', aggregateId: { in: departmentIds } },
    });
    await f.prisma.department.updateMany({
      where: { id: { in: departmentIds } },
      data: { parentId: null },
    });
    await f.prisma.department.deleteMany({ where: { id: { in: departmentIds } } });
    await f.cleanup();
  });

  it('PATCH /reorder сохраняет sortOrder и layoutColumn, пишет outbox-событие и поддерживает идемпотентность', async () => {
    const parent = await createDepartment({ name: `Гребёнка-родитель ${f.runId}` });
    const first = await createDepartment({ name: `Группа А ${f.runId}`, parentId: parent.id });
    const second = await createDepartment({ name: `Группа Б ${f.runId}`, parentId: parent.id });
    const third = await createDepartment({ name: `Группа В ${f.runId}`, parentId: parent.id });

    const key = randomUUID();
    const body = {
      parentId: parent.id,
      items: [
        { id: third.id, sortOrder: 0, layoutColumn: 0 },
        { id: first.id, sortOrder: 1, layoutColumn: 0 },
        { id: second.id, sortOrder: 2, layoutColumn: 1 },
      ],
    };

    const res = await f.api(f.users.directory, 'PATCH', '/directory/departments/reorder', {
      body,
      key,
    });
    expect(res.status).toBe(204);

    // Повтор с тем же Idempotency-Key возвращает тот же 204 без ошибки.
    const replay = await f.api(f.users.directory, 'PATCH', '/directory/departments/reorder', {
      body,
      key,
    });
    expect(replay.status).toBe(204);

    const treeRes = await f.api(
      f.users.directory,
      'GET',
      '/directory/departments/tree?kind=management',
    );
    expect(treeRes.status).toBe(200);
    const tree = departmentNodeSchema.array().parse(await treeRes.json());
    const findNode = (nodes: typeof tree, id: string): (typeof tree)[number] | undefined => {
      for (const node of nodes) {
        if (node.id === id) return node;
        const found = findNode(node.children, id);
        if (found) return found;
      }
      return undefined;
    };
    const parentNode = findNode(tree, parent.id);
    expect(parentNode?.children.map((c) => [c.id, c.sortOrder, c.layoutColumn])).toEqual([
      [third.id, 0, 0],
      [first.id, 1, 0],
      [second.id, 2, 1],
    ]);

    expect(
      await lastEventPayload('department', parent.id, 'directory.department.reordered'),
    ).toEqual({
      parentId: parent.id,
      departmentIds: [third.id, first.id, second.id],
    });

    // Перенос к другому родителю сбрасывает layoutColumn в null.
    const otherParent = await createDepartment({ name: `Другой родитель ${f.runId}` });
    const moveRes = await patch(`/directory/departments/${second.id}`, {
      parentId: otherParent.id,
    });
    expect(moveRes.status).toBe(200);
    const moved = departmentNodeSchema.parse(await moveRes.json());
    expect(moved.layoutColumn).toBeNull();
  });

  it('сотрудник без directory.manage получает 403, а чужой ребёнок — 400 DIRECTORY_REFERENCE_INVALID', async () => {
    const parentA = await createDepartment({ name: `Гребёнка-А ${f.runId}` });
    const parentB = await createDepartment({ name: `Гребёнка-Б ${f.runId}` });
    const childA = await createDepartment({ name: `Ребёнок А ${f.runId}`, parentId: parentA.id });
    const childB = await createDepartment({ name: `Ребёнок Б ${f.runId}`, parentId: parentB.id });

    const forbidden = await f.api(f.users.employee, 'PATCH', '/directory/departments/reorder', {
      body: {
        parentId: parentA.id,
        items: [{ id: childA.id, sortOrder: 0, layoutColumn: 0 }],
      },
      key: randomUUID(),
    });
    expect(forbidden.status).toBe(403);

    const foreign = await patch('/directory/departments/reorder', {
      parentId: parentA.id,
      items: [{ id: childB.id, sortOrder: 0, layoutColumn: 0 }],
    });
    expect(foreign.status).toBe(400);
    expect(apiErrorResponseSchema.parse(await foreign.json()).code).toBe(
      ErrorCode.DIRECTORY_REFERENCE_INVALID,
    );
  });

  it('поддерживает layoutColumn: null (горизонтальный ряд) и сбрасывает layoutColumn при DELETE родителя', async () => {
    const grandParent = await createDepartment({ name: `Дедушка ${f.runId}` });
    const mid = await createDepartment({
      name: `Промежуточный ${f.runId}`,
      parentId: grandParent.id,
    });
    const leafA = await createDepartment({ name: `Лист А ${f.runId}`, parentId: mid.id });
    const leafB = await createDepartment({ name: `Лист Б ${f.runId}`, parentId: mid.id });

    // Сначала проверяем SQL-ветку NULL::int для горизонтального ряда.
    const rowRes = await patch('/directory/departments/reorder', {
      parentId: mid.id,
      items: [
        { id: leafB.id, sortOrder: 0, layoutColumn: null },
        { id: leafA.id, sortOrder: 1, layoutColumn: null },
      ],
    });
    expect(rowRes.status).toBe(204);
    const afterRow = await f.prisma.department.findMany({
      where: { id: { in: [leafA.id, leafB.id] } },
      select: { id: true, sortOrder: true, layoutColumn: true },
      orderBy: { sortOrder: 'asc' },
    });
    expect(afterRow).toEqual([
      { id: leafB.id, sortOrder: 0, layoutColumn: null },
      { id: leafA.id, sortOrder: 1, layoutColumn: null },
    ]);

    // Назначаем ручные колонки, затем удаляем родителя mid — поднятые дети сбрасывают layoutColumn в null.
    const combRes = await patch('/directory/departments/reorder', {
      parentId: mid.id,
      items: [
        { id: leafA.id, sortOrder: 0, layoutColumn: 0 },
        { id: leafB.id, sortOrder: 1, layoutColumn: 2 },
      ],
    });
    expect(combRes.status).toBe(204);

    const delRes = await f.api(f.users.directory, 'DELETE', `/directory/departments/${mid.id}`, {
      key: randomUUID(),
    });
    expect(delRes.status).toBe(204);

    const reparented = await f.prisma.department.findMany({
      where: { id: { in: [leafA.id, leafB.id] } },
      select: { id: true, parentId: true, layoutColumn: true },
    });
    expect(reparented).toHaveLength(2);
    for (const child of reparented) {
      expect(child.parentId).toBe(grandParent.id);
      expect(child.layoutColumn).toBeNull();
    }
  });
});
