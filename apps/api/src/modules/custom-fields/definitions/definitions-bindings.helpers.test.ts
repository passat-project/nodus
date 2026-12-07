import { describe, expect, it, vi } from 'vitest';

import { ensureFieldBindingConfigs } from './definitions-bindings.helpers.js';

describe('ensureFieldBindingConfigs (#557)', () => {
  it('создаёт отсутствующие привязки и дозаполняет только пустую формулу/numberOnCreate без перезаписи', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'b2', numberOnCreate: false, defaultFormula: null })
      .mockResolvedValueOnce({
        id: 'b3',
        numberOnCreate: true,
        defaultFormula: { kind: 'literal', value: 'custom' },
      });
    const create = vi.fn(async () => ({}));
    const update = vi.fn(async () => ({}));
    const db = { fieldBinding: { findUnique, create, update } } as never;

    await ensureFieldBindingConfigs(db, 'process_type', 'pt-1', []);
    expect(findUnique).not.toHaveBeenCalled();

    await ensureFieldBindingConfigs(db, 'process_type', 'pt-1', [
      { fieldId: 'f1', numberOnCreate: true, defaultFormula: { kind: 'literal', value: 'a' } },
      { fieldId: 'f2', numberOnCreate: true, defaultFormula: { kind: 'literal', value: 'b' } },
      { fieldId: 'f3', numberOnCreate: true, defaultFormula: { kind: 'literal', value: 'c' } },
    ]);

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          definitionId: 'f1',
          numberOnCreate: true,
          defaultFormula: { kind: 'literal', value: 'a' },
        }),
      }),
    );
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'b2' },
      data: { numberOnCreate: true, defaultFormula: { kind: 'literal', value: 'b' } },
    });
  });
});
