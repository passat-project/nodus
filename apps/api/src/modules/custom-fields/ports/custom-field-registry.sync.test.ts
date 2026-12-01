import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { invalidValues } from './custom-field-registry.provider.js';
import { makeRegistry } from './custom-field-registry.test-kit.js';

/**
 * Слоты форм мест и доменная ошибка значений (#631): syncPlaceBindings
 * раздельно ставит/снимает слоты; invalidValues — 422 с перечнем полей.
 * Вынесено из custom-field-registry.provider.test.ts (I5).
 */

describe('CustomFieldRegistry.syncPlaceBindings (#631, Р10)', () => {
  it('process_type не имеет форм-слотов — ошибка программиста', async () => {
    const { registry, repository } = makeRegistry([]);
    await expect(
      registry.syncPlaceBindings({ kind: 'process_type', id: 't-1' }, ['f-a'], []),
    ).rejects.toThrow('process_type has no form slots');
    expect(repository.syncTargets).not.toHaveBeenCalled();
  });

  it('project_type/node_kind: добавленные слоты и снятые — раздельно', async () => {
    const { registry, repository } = makeRegistry([]);
    await registry.syncPlaceBindings({ kind: 'project_type', id: 'pt-1' }, ['f-a', 'f-b'], ['f-c']);
    await registry.syncPlaceBindings({ kind: 'node_kind', id: 'nk-1' }, [], ['f-d']);
    expect(repository.syncTargets).toHaveBeenCalledWith(
      'project_type',
      'pt-1',
      ['f-a', 'f-b'],
      ['f-c'],
      undefined,
    );
    expect(repository.syncTargets).toHaveBeenCalledWith(
      'node_kind',
      'nk-1',
      [],
      ['f-d'],
      undefined,
    );
  });
});

describe('invalidValues (#431, Р2)', () => {
  it('доменная ошибка 422 с перечнем полей', () => {
    const error = invalidValues([{ fieldId: 'f-a', reason: 'unknown', message: 'Unknown' }]);
    expect(error.code).toBe(ErrorCode.CUSTOM_FIELD_VALUE_INVALID);
    expect(error.details).toEqual({
      issues: [{ fieldId: 'f-a', reason: 'unknown', message: 'Unknown' }],
    });
  });
});
