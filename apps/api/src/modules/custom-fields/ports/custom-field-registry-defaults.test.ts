import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ACTOR, definition, makeRegistry } from './custom-field-registry.test-kit.js';

/** Покрытие чанкованной валидации >50 умолчаний и защиты отвязанных счётчиков (W10-09). */
describe('CustomFieldRegistryProvider — чанкованные умолчания и отвязанный счётчик', () => {
  it('валидирует >50 умолчаний чанками по 50 и не допускает стирания отвязанного счётчика', async () => {
    const manyDefs = Array.from({ length: 55 }, (_, i) =>
      definition({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        type: 'text',
      }),
    );
    const detachedCounter = definition({
      id: '00000000-0000-4000-8000-000000000099',
      type: 'counter',
      bindings: {
        processTypeIds: ['other-type'],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
    });
    const { registry, defaults, validator } = makeRegistry([...manyDefs, detachedCounter]);
    const allDefaults = Object.fromEntries(manyDefs.map((d, i) => [d.id, `val-${i}`]));
    defaults.resolve.mockResolvedValue(allDefaults);

    const values = await registry.prepareCreate({
      input: {},
      authorId: 'author-1',
      actor: ACTOR,
    });
    expect(Object.keys(values)).toHaveLength(55);
    expect(validator.validate).toHaveBeenCalledTimes(3);

    await expect(
      registry.prepareUpdate({
        actor: ACTOR,
        current: { [detachedCounter.id]: '№ 1' },
        patch: { [detachedCounter.id]: null },
        target: { kind: 'process_type', id: 't-1' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NUMBER_CELL_IMMUTABLE });
  });
});
