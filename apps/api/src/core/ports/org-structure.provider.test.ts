import { describe, expect, it, vi } from 'vitest';

import { OrgStructureProvider } from './org-structure.provider.js';

function make() {
  const prisma = {
    user: { findUnique: vi.fn() },
    department: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  };
  return { provider: new OrgStructureProvider(prisma as never), prisma };
}

describe('OrgStructureProvider — решающие (#433)', () => {
  it('managersOf: ближайший на каждого, пустой вход — без запроса', async () => {
    const { provider, prisma } = make();
    await expect(provider.managersOf([])).resolves.toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    prisma.$queryRaw.mockResolvedValue([
      { origin: 'u-1', managerId: 'm-1' },
      { origin: 'u-2', managerId: 'm-2' },
    ] as never);
    await expect(provider.managersOf(['u-1', 'u-2', 'u-1'])).resolves.toEqual(
      new Map([
        ['u-1', 'm-1'],
        ['u-2', 'm-2'],
      ]),
    );
  });
});

describe('OrgStructureProvider — руководители подразделений (#436)', () => {
  it('headsOf: руководитель каждого подразделения, пустой вход — без запроса', async () => {
    const { provider, prisma } = make();
    await expect(provider.headsOf([])).resolves.toEqual(new Map());
    expect(prisma.department.findMany).not.toHaveBeenCalled();

    prisma.department.findMany.mockResolvedValue([
      { id: 'd-1', headId: 'u-1' },
      { id: 'd-2', headId: null },
    ] as never);

    // Подразделение без руководителя пары не даёт: исполнителя по такому
    // правилу нет (шаг откажет `people_empty`).
    await expect(provider.headsOf(['d-1', 'd-2', 'd-1'])).resolves.toEqual(
      new Map([['d-1', 'u-1']]),
    );
    expect(prisma.department.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['d-1', 'd-2'] },
        isActive: true,
        kind: 'management',
        head: { is: { status: 'active' } },
      },
      select: { id: true, headId: true },
    });
  });
});
