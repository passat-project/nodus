import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { makeService, row } from './definitions-service.test-kit.js';

const DEF_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_1 = '22222222-2222-4222-8222-222222222222';
const DICT_ID = '33333333-3333-4333-8333-333333333333';

describe('DefinitionsService.update: сужение settings.multiple (#1748)', () => {
  it('возвращает 409 CUSTOM_FIELD_MULTIPLE_IN_USE с count, если в записях есть > 1 значения', async () => {
    const h = makeService();
    const defRow = row({
      id: DEF_ID,
      type: 'project',
      settings: { multiple: true },
    });
    h.definitions.findById.mockResolvedValue(defRow);
    const usageService = { countMultiValues: vi.fn(async () => 68) };
    (h.service as unknown as { usageService: typeof usageService }).usageService = usageService;

    await expect(
      h.service.update(DEF_ID, { settings: { multiple: false } }, 'actor-1', [
        Permission.CUSTOM_FIELD_MANAGE,
      ]),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE,
      details: { count: 68 },
    });
    expect(h.definitions.update).not.toHaveBeenCalled();
  });

  it('разрешает сужение multiple: true → false при count === 0 и сжимает 1-элементное умолчание', async () => {
    const h = makeService();
    const defRow = row({
      id: DEF_ID,
      type: 'enum',
      settings: { dictionaryId: DICT_ID, multiple: true },
      defaultValue: { kind: 'static', value: [ITEM_1] },
    });
    h.definitions.findById.mockResolvedValue(defRow);
    h.dictionaries.dictionaryRefs.mockResolvedValue([
      { id: DICT_ID, code: 'd', name: 'Д', isSystem: false },
    ]);
    const usageService = {
      countMultiValues: vi.fn(async () => 0),
      normalizeSingleValues: vi.fn(async () => undefined),
    };
    (h.service as unknown as { usageService: typeof usageService }).usageService = usageService;

    await h.service.update(DEF_ID, { settings: { multiple: false } }, 'actor-1', [
      Permission.CUSTOM_FIELD_MANAGE,
      Permission.DICTIONARY_MANAGE,
    ]);

    expect(usageService.normalizeSingleValues).toHaveBeenCalledWith(DEF_ID, expect.anything());
    expect(h.definitions.update).toHaveBeenCalledWith(
      DEF_ID,
      expect.objectContaining({
        settings: expect.objectContaining({ multiple: false }),
        defaultValue: { kind: 'static', value: ITEM_1 },
      }),
      expect.anything(),
    );
  });
});
