import { describe, expect, it, vi } from 'vitest';

import { FileAccessRegistry } from './file-access.registry.js';

const contributor = {
  fileAccessContext: 'chat',
  check: vi.fn(async () => ({ canView: true, canEdit: true })),
};

describe('FileAccessRegistry (#55, F1)', () => {
  it('находит контрибьюторов по маркеру fileAccessContext', () => {
    const discovery = {
      getProviders: () => [
        { instance: contributor },
        { instance: { check: vi.fn() } }, // без маркера — не контрибьютор
        { instance: null },
        { instance: { fileAccessContext: 'letter' } }, // без check
      ],
    };
    const registry = new FileAccessRegistry(discovery as never);
    registry.onModuleInit();
    expect(registry.contributors()).toEqual([contributor]);
  });

  it('isTextDenied разворачивает derived_from к корню и использует tx при передаче', async () => {
    const isTextDeniedA = vi.fn(async () => false);
    const isTextDeniedB = vi.fn(async (id: string) => id === 'root-1');
    const discovery = {
      getProviders: () => [
        { instance: { fileAccessContext: 'no-method', check: vi.fn() } },
        { instance: { fileAccessContext: 'a', check: vi.fn(), isTextDenied: isTextDeniedA } },
        { instance: { fileAccessContext: 'b', check: vi.fn(), isTextDenied: isTextDeniedB } },
      ],
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [{ id: 'thumb-1', derivedFrom: 'root-1' }]),
    };
    const tx = {
      $queryRaw: vi.fn(async () => [{ id: 'thumb-2', derivedFrom: null }]),
    };

    const registry = new FileAccessRegistry(discovery as never, prisma as never);
    registry.onModuleInit();

    await expect(registry.isTextDenied('thumb-1')).resolves.toBe(true);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(isTextDeniedA).toHaveBeenCalledWith('root-1', undefined);
    expect(isTextDeniedB).toHaveBeenCalledWith('root-1', undefined);

    // Передача tx переключает SQL-резолв корней на tx и пробрасывает tx в контрибьюторов.
    await expect(registry.isTextDenied('thumb-2', tx as never)).resolves.toBe(false);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(isTextDeniedB).toHaveBeenCalledWith('thumb-2', tx);

    // Без prisma и tx резолвер возвращает исходный fileId.
    const noDbRegistry = new FileAccessRegistry(discovery as never);
    noDbRegistry.onModuleInit();
    await expect(noDbRegistry.isTextDenied('root-1')).resolves.toBe(true);
  });

  it('filterTextDenied разворачивает derived_from и батчево опрашивает textDeniedFileIds только для remaining', async () => {
    const textDeniedA = vi.fn(async () => new Set(['root-1']));
    const textDeniedB = vi.fn(async () => new Set(['root-2']));
    const textDeniedC = vi.fn(async () => new Set<string>());
    const discovery = {
      getProviders: () => [
        {
          instance: {
            fileAccessContext: 'chat',
            check: vi.fn(),
            textDeniedFileIds: textDeniedA,
          },
        },
        {
          instance: {
            fileAccessContext: 'letter',
            check: vi.fn(),
            textDeniedFileIds: textDeniedB,
          },
        },
        {
          instance: {
            fileAccessContext: 'extra',
            check: vi.fn(),
            textDeniedFileIds: textDeniedC,
          },
        },
      ],
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [
        { id: 'thumb-1a', derivedFrom: 'root-1' },
        { id: 'thumb-1b', derivedFrom: 'root-1' },
        { id: 'thumb-2', derivedFrom: 'root-2' },
      ]),
    };

    const registry = new FileAccessRegistry(discovery as never, prisma as never);
    registry.onModuleInit();

    await expect(registry.filterTextDenied([])).resolves.toEqual(new Set());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    const denied = await registry.filterTextDenied(['thumb-1a', 'thumb-1a', 'thumb-1b', 'thumb-2']);

    expect(denied).toEqual(new Set(['thumb-1a', 'thumb-1b', 'thumb-2']));
    expect(textDeniedA).toHaveBeenCalledWith(['root-1', 'root-2'], undefined);
    // Второй контрибьютор получает только оставшийся root-2; третий не вызывается вовсе (break).
    expect(textDeniedB).toHaveBeenCalledWith(['root-2'], undefined);
    expect(textDeniedC).not.toHaveBeenCalled();
  });

  it('filterTextDenied поддерживает fallback на поштучный isTextDenied без повтора для уже запрещённых', async () => {
    const textDeniedBatch = vi.fn(async () => new Set(['root-1']));
    const isTextDeniedSingle = vi.fn(async (id: string) => id === 'root-2');
    const discovery = {
      getProviders: () => [
        { instance: { fileAccessContext: 'noop', check: vi.fn() } },
        {
          instance: {
            fileAccessContext: 'batch',
            check: vi.fn(),
            textDeniedFileIds: textDeniedBatch,
          },
        },
        {
          instance: {
            fileAccessContext: 'single',
            check: vi.fn(),
            isTextDenied: isTextDeniedSingle,
          },
        },
      ],
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [{ id: 'thumb-1', derivedFrom: 'root-1' }]),
    };

    const registry = new FileAccessRegistry(discovery as never, prisma as never);
    registry.onModuleInit();

    const denied = await registry.filterTextDenied(['thumb-1', 'root-2', 'root-3']);
    expect(denied).toEqual(new Set(['thumb-1', 'root-2']));
    // root-1 уже отсеян батчевым контрибьютором и не перепроверяется поштучно.
    expect(isTextDeniedSingle.mock.calls).toEqual([
      ['root-2', undefined],
      ['root-3', undefined],
    ]);
  });
});
