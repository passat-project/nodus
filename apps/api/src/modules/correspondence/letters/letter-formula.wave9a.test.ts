import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { FormulaCellRef } from '../../custom-fields/ports/formula-cells.port.js';
import { LetterFormulaService } from './letter-formula.service.js';
import type { LetterDetailRow } from './letter-row.js';

const LETTER = '63200000-0000-4000-8000-000000000201';
const FIELD = '63200000-0000-4000-8000-000000000202';
const REGISTRAR = {
  id: '63200000-0000-4000-8000-000000000203',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;

const ROW = {
  id: LETTER,
  typeId: '63200000-0000-4000-8000-000000000205',
  registeredAt: new Date('2026-11-06T08:00:00.000Z'),
  systemState: 'active',
  addresseeId: null,
  registrarId: REGISTRAR.id,
  confidential: false,
  createdBy: REGISTRAR.id,
  customFields: {},
  deletedAt: null,
} as unknown as LetterDetailRow;

function setup() {
  const query = { visibleRow: vi.fn(async () => ROW) };
  const repo = {
    lock: vi.fn(async () => undefined),
    findDetailById: vi.fn(async () => ROW),
    participants: vi.fn(async () => [{ userId: REGISTRAR.id, role: 'member' }]),
  };
  const fields = {
    applyFormulaValues: vi.fn<
      (
        tx: unknown,
        input: { letterId: string; values: Record<string, unknown>; actorId: string | null },
      ) => Promise<string[]>
    >(async () => []),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const cells = {
    dependentCellsByValues: vi.fn(async (): Promise<FormulaCellRef[]> => []),
    cellsForHost: vi.fn(async (): Promise<FormulaCellRef[]> => []),
    recalc: vi.fn<
      (
        tx: unknown,
        cell: FormulaCellRef,
        depth: number,
      ) => Promise<{
        value: unknown;
        error: { code: string; message: string } | null;
        changed: boolean;
        errorChanged: boolean;
        silent: boolean;
      }>
    >(async (_tx, cell) => ({
      value: `val-${cell.fieldId}`,
      error: null,
      changed: true,
      errorChanged: false,
      silent: false,
    })),
  };
  const service = new LetterFormulaService(
    { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
    query as never,
    repo as never,
    fields as never,
    eventBus as never,
    cells as never,
  );
  return { service, fields, eventBus, cells };
}

/** Регрессионные unit-тесты пересчёта формул писем (W2-02). */
describe('LetterFormulaService (W2-02)', () => {
  it('10 независимых формульных ячеек на одном письме пересчитываются за один проход без ложного cycle', async () => {
    const { service, cells, fields, eventBus } = setup();
    const tenCells: FormulaCellRef[] = Array.from({ length: 10 }, (_, idx) => ({
      cellId: `cell-${idx}`,
      hostKind: 'letter',
      hostId: LETTER,
      fieldId: `63200000-0000-4000-8000-0000000003${String(idx).padStart(2, '0')}`,
    }));
    cells.cellsForHost.mockResolvedValueOnce(tenCells);

    await service.recalcCells({} as never, REGISTRAR.id, LETTER, [], 1);

    expect(cells.recalc).toHaveBeenCalledTimes(10);
    expect(fields.applyFormulaValues).toHaveBeenCalledTimes(1);
    const writtenValues = fields.applyFormulaValues.mock.calls[0]?.[1]?.values ?? {};
    expect(Object.keys(writtenValues)).toHaveLength(10);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('onlyDependentOwn: при изменении только cf.* пересчитывает лишь зависимые ячейки письма', async () => {
    const { service, cells } = setup();
    const depCell: FormulaCellRef = {
      cellId: 'dep-1',
      hostKind: 'letter',
      hostId: LETTER,
      fieldId: FIELD,
    };
    cells.dependentCellsByValues.mockResolvedValueOnce([depCell]);

    await service.recalcCells({} as never, REGISTRAR.id, LETTER, [42], 1, {
      onlyDependentOwn: true,
    });

    expect(cells.cellsForHost).not.toHaveBeenCalled();
    expect(cells.recalc).toHaveBeenCalledTimes(1);
    expect(cells.recalc).toHaveBeenCalledWith(expect.anything(), depCell, 1);
  });

  it('при cycle (даже с silent: true) очищает значение ячейки в JSONB и эмитит FORMULA_CHANGED', async () => {
    const { service, cells, fields, eventBus } = setup();
    cells.cellsForHost.mockResolvedValueOnce([
      { cellId: 'c1', hostKind: 'letter', hostId: LETTER, fieldId: FIELD },
    ]);
    cells.recalc.mockResolvedValueOnce({
      value: null,
      error: { code: 'cycle', message: 'Циклическая зависимость' },
      changed: true,
      errorChanged: true,
      silent: true,
    });

    await service.recalcCells({} as never, REGISTRAR.id, LETTER, [], 9);

    expect(fields.applyFormulaValues).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ letterId: LETTER, values: { [FIELD]: null } }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'custom_field.formula_changed',
      expect.objectContaining({ fieldId: FIELD, hasError: true }),
      expect.anything(),
    );
  });
});
