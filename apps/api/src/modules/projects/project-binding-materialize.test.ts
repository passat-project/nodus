import { describe, expect, it, vi } from 'vitest';
import { FORMULA_LIMITS } from '@nodus/contracts';

import { materializeProjectHostBindings } from './project-binding-materialize.js';

/**
 * Юнит-тесты материализации формул привязки проектов и папок (BIZ-08).
 */

describe('materializeProjectHostBindings (BIZ-08)', () => {
  const makeTx = () => ({ $executeRawUnsafe: vi.fn(async () => 0) });

  it('записывает вычисленные поля проекта и папки внутри SAVEPOINT', async () => {
    const tx = makeTx();
    const writer = {
      writeProject: vi.fn(async () => undefined),
      writeNode: vi.fn(async () => undefined),
    };
    const cells = {
      computeBindingValues: vi.fn(async () => ({
        changedFields: ['11111111-1111-4111-8111-111111111111'],
        values: { '11111111-1111-4111-8111-111111111111': '0359-1' },
      })),
    };

    await materializeProjectHostBindings({
      tx: tx as never,
      cells: cells as never,
      writer: writer as never,
      hostKind: 'project',
      projectId: 'p1',
      hostId: 'p1',
      actorId: 'u1',
      placeId: 'pt1',
    });
    expect(writer.writeProject).toHaveBeenCalledWith(
      tx,
      'u1',
      'p1',
      '11111111-1111-4111-8111-111111111111',
      '0359-1',
      { formulaWrite: true, formulaDepth: 0 },
    );

    await materializeProjectHostBindings({
      tx: tx as never,
      cells: cells as never,
      writer: writer as never,
      hostKind: 'node',
      projectId: 'p1',
      hostId: 'n1',
      actorId: 'u1',
      includeActor: true,
    });
    expect(writer.writeNode).toHaveBeenCalledWith(
      tx,
      'u1',
      'p1',
      'n1',
      '11111111-1111-4111-8111-111111111111',
      '0359-1',
      { includeActor: true, formulaWrite: true, formulaDepth: 0 },
    );
  });

  it('изолирует ошибку записи отдельного поля и пишет диагностику в debug-лог', async () => {
    const tx = makeTx();
    const writer = {
      writeProject: vi.fn(async () => {
        throw new Error('ошибка валидации');
      }),
      writeNode: vi.fn(),
    };
    const cells = {
      computeBindingValues: vi.fn(async () => ({
        changedFields: ['f1'],
        values: { f1: null },
      })),
    };
    const log = { debug: vi.fn() };

    await expect(
      materializeProjectHostBindings({
        tx: tx as never,
        cells: cells as never,
        writer: writer as never,
        hostKind: 'project',
        projectId: 'p1',
        hostId: 'p1',
        actorId: null,
        log,
      }),
    ).resolves.toBeUndefined();
    expect(log.debug).toHaveBeenCalledTimes(1);
  });

  it('стоп-кран при depth > FORMULA_LIMITS.cascadeDepth останавливает пересчёт и пишет warn', async () => {
    const tx = makeTx();
    const writer = {
      lockProject: vi.fn(async () => true),
      writeProjectBatch: vi.fn(async () => undefined),
    };
    const cells = {
      computeBindingValues: vi.fn(async () => ({
        changedFields: ['f1'],
        values: { f1: 'val' },
      })),
    };
    const log = { warn: vi.fn(), debug: vi.fn() };

    // При depth = cascadeDepth + 1 срабатывает стоп-кран до любых блокировок и вычислений.
    await materializeProjectHostBindings({
      tx: tx as never,
      cells: cells as never,
      writer: writer as never,
      hostKind: 'project',
      projectId: 'p1',
      hostId: 'p1',
      actorId: 'u1',
      depth: FORMULA_LIMITS.cascadeDepth + 1,
      log,
    });
    expect(writer.lockProject).not.toHaveBeenCalled();
    expect(cells.computeBindingValues).not.toHaveBeenCalled();
    expect(writer.writeProjectBatch).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      { hostKind: 'project', hostId: 'p1', depth: FORMULA_LIMITS.cascadeDepth + 1 },
      expect.any(String),
    );

    // На границе depth = cascadeDepth пересчёт ещё выполняется и пробрасывает formulaDepth.
    await materializeProjectHostBindings({
      tx: tx as never,
      cells: cells as never,
      writer: writer as never,
      hostKind: 'project',
      projectId: 'p1',
      hostId: 'p1',
      actorId: 'u1',
      depth: FORMULA_LIMITS.cascadeDepth,
      log,
    });
    expect(writer.writeProjectBatch).toHaveBeenCalledWith(
      tx,
      'u1',
      'p1',
      { f1: 'val' },
      { formulaWrite: true, formulaDepth: FORMULA_LIMITS.cascadeDepth },
    );
  });
});
