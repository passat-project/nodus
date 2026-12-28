import { describe, expect, it } from 'vitest';
import { TASK_ATTACHMENT_LIMITS } from '@nodus/contracts';

import { transitionFormInputSchema } from './transition-form-input.schemas.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

/** Unit-тесты схемы `transitionFormInputSchema.shape.result` с прямыми `fileIds` (#1916, W1-02-1). */
describe('transitionFormInputSchema result.fileIds (#1916)', () => {
  it('принимает валидные уникальные fileIds и допускает их отсутствие', () => {
    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [], fileIds: [UUID_1, UUID_2] },
      }).success,
    ).toBe(true);
    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [] },
      }).success,
    ).toBe(true);
    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [], fileIds: [] },
      }).success,
    ).toBe(true);
  });

  it('отклоняет дубликаты, невалидные UUID и превышение лимита maxResultFiles', () => {
    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [], fileIds: [UUID_1, UUID_1] },
      }).success,
    ).toBe(false);

    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [], fileIds: ['not-a-uuid'] },
      }).success,
    ).toBe(false);

    const tooMany = Array.from(
      { length: TASK_ATTACHMENT_LIMITS.maxResultFiles + 1 },
      (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
    );
    expect(
      transitionFormInputSchema.safeParse({
        result: { text: 'Готово', messageIds: [], fileIds: tooMany },
      }).success,
    ).toBe(false);
  });
});
