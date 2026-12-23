import 'reflect-metadata';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { invalidateAllOrgRoleCaches } from '../../src/core/ports/org-role-cache.js';

import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../src/core/ports/org-structure.port.js';
import { setupChatFixture } from './chat-fixtures.js';

/**
 * Порт оргструктуры (#441, ADR-0025 §3) на живом стеке: цепочка руководителей
 * вверх (managerId → руководитель подразделения → руководитель родительского),
 * без циклов и самоссылки, глубина ограничена. Должности как источник
 * решающего удалены (#806), их методы порта здесь больше не проверяются.
 */
describe('Порт оргструктуры: решающие (#441)', () => {
  let chat: Awaited<ReturnType<typeof setupChatFixture<'a' | 'b' | 'c' | 'd'>>>;
  let port: OrgStructureReader;
  const departmentIds: string[] = [];

  beforeAll(async () => {
    chat = await setupChatFixture(['a', 'b', 'c', 'd']);
    port = chat.app.get(ORG_STRUCTURE_READER);
  });

  // Фикстура меняет таблицы users/departments напрямую через Prisma в обход DirectoryService и outbox,
  // поэтому сбрасываем in-process кэш оргструктуры между кейсами (#1431).
  beforeEach(() => {
    invalidateAllOrgRoleCaches();
  });

  afterAll(async () => {
    try {
      for (const id of [...departmentIds].reverse()) {
        await chat.prisma.department.delete({ where: { id } }).catch(() => undefined);
      }
    } finally {
      await chat.cleanup();
    }
  });

  const department = async (name: string, headId: string | null, parentId?: string) => {
    // #817: «один человек — глава одного узла» держится уникальным индексом
    // `UNIQUE(head_id)`. Фикстура пишет в обход сервиса (#946), поэтому
    // переиспользуемый глава снимается с прежних узлов набора вручную —
    // иначе создание падает P2002 на повторном headId.
    if (headId) {
      await chat.prisma.department.updateMany({
        where: { id: { in: departmentIds }, headId },
        data: { headId: null },
      });
    }
    const created = await chat.prisma.department.create({
      data: {
        name: `${name} ${chat.runId}`,
        kind: 'management',
        headId,
        parentId,
      },
      select: { id: true },
    });
    departmentIds.push(created.id);
    return created.id;
  };

  it('managerChainOf: managerId → managerId (ближайший первым)', async () => {
    await chat.prisma.user.update({
      where: { id: chat.users.c.id },
      data: { status: 'active', managerId: null },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.a.id },
      data: { managerId: chat.users.b.id },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.b.id },
      data: { managerId: chat.users.c.id },
    });

    expect(await port.managerChainOf(chat.users.a.id)).toEqual([chat.users.b.id, chat.users.c.id]);
  });

  it('managerChainOf: без managerId — руководитель подразделения, затем родительского', async () => {
    const parent = await department('Родитель', chat.users.d.id);
    const child = await department('Дочернее', null, parent);
    await chat.prisma.user.update({
      where: { id: chat.users.a.id },
      data: { managerId: null, departmentId: child },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.d.id },
      data: { departmentId: null, managerId: null },
    });

    // У ребёнка руководителя нет — поднимаемся к родительскому подразделению.
    expect(await port.managerChainOf(chat.users.a.id)).toEqual([chat.users.d.id]);
  });

  it('managerChainOf: цикл A↔B завершается, сам себе не руководитель', async () => {
    await chat.prisma.user.update({
      where: { id: chat.users.a.id },
      data: { managerId: chat.users.b.id, departmentId: null },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.b.id },
      data: { managerId: chat.users.a.id },
    });

    expect(await port.managerChainOf(chat.users.a.id)).toEqual([chat.users.b.id]);
    expect(await port.managerChainOf(chat.users.b.id)).toEqual([chat.users.a.id]);
  });

  it('managerChainOf: руководитель собственного подразделения не попадает в свою цепочку', async () => {
    const dep = await department('Сам себе', chat.users.c.id);
    await chat.prisma.user.update({
      where: { id: chat.users.c.id },
      data: { managerId: null, departmentId: dep },
    });

    expect(await port.managerChainOf(chat.users.c.id)).toEqual([]);
  });

  it('managerChainOf: руководитель своего отдела поднимается к родительскому', async () => {
    const parent = await department('Верх', chat.users.d.id);
    const dep = await department('Свой отдел', chat.users.c.id, parent);
    await chat.prisma.user.update({
      where: { id: chat.users.c.id },
      data: { managerId: null, departmentId: dep },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.d.id },
      data: { managerId: null, departmentId: null },
    });

    expect(await port.managerChainOf(chat.users.c.id)).toEqual([chat.users.d.id]);
  });

  it('managerChainOf: уволенный руководитель пропускается, шаг идёт выше', async () => {
    await chat.prisma.user.update({
      where: { id: chat.users.a.id },
      data: { managerId: chat.users.b.id, departmentId: null },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.b.id },
      data: { managerId: chat.users.c.id, status: 'deactivated' },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.c.id },
      data: { managerId: null, departmentId: null },
    });

    expect(await port.managerChainOf(chat.users.a.id)).toEqual([chat.users.c.id]);
  });

  it('managersOf: ближайший активный на каждого, уволенный пропускается (#433)', async () => {
    // a → b (уволен) → c: ближайший активный для a — c.
    const managers = await port.managersOf([chat.users.a.id, chat.users.c.id]);
    expect(managers.get(chat.users.a.id)).toBe(chat.users.c.id);
    expect(managers.has(chat.users.c.id)).toBe(false);
    expect(await port.managersOf([])).toEqual(new Map());
  });

  it('subordinateIds: зам не получает начальника и другого зама своего отдела, но видит дочерний отдел и только active (W9-07)', async () => {
    // a — начальник родительского отдела, b — зам родительского, c — второй зам родительского, d — начальник дочернего.
    for (const user of [chat.users.a, chat.users.b, chat.users.c, chat.users.d]) {
      await chat.prisma.user.update({
        where: { id: user.id },
        data: { status: 'active', managerId: null, departmentId: null },
      });
    }
    const parent = await department('Родитель зам-теста', chat.users.a.id);
    const child = await department('Дочерний зам-теста', chat.users.d.id, parent);
    await chat.prisma.user.update({
      where: { id: chat.users.a.id },
      data: { departmentId: parent },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.b.id },
      data: { departmentId: parent },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.c.id },
      data: { departmentId: parent },
    });
    await chat.prisma.user.update({
      where: { id: chat.users.d.id },
      data: { departmentId: child },
    });
    await chat.prisma.departmentDeputy.createMany({
      data: [
        { departmentId: parent, userId: chat.users.b.id, sortOrder: 0 },
        { departmentId: parent, userId: chat.users.c.id, sortOrder: 1 },
      ],
    });

    // Заместитель b не видит начальника a и со-зама c, но видит начальника дочернего отдела d.
    expect(await port.subordinateIds(chat.users.b.id)).toEqual([chat.users.d.id]);

    // Начальник a видит всех активных в своём и дочернем отделе.
    expect((await port.subordinateIds(chat.users.a.id)).sort()).toEqual(
      [chat.users.b.id, chat.users.c.id, chat.users.d.id].sort(),
    );

    // Деактивированный сотрудник исключается и из ветки отделов, и из цепочки manager_id.
    invalidateAllOrgRoleCaches();
    await chat.prisma.user.update({
      where: { id: chat.users.d.id },
      data: { status: 'deactivated', managerId: chat.users.b.id },
    });
    expect(await port.subordinateIds(chat.users.b.id)).toEqual([]);
  });
});
