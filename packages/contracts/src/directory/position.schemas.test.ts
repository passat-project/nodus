import { describe, expect, it } from 'vitest';

import {
  createPositionSchema,
  positionListQuerySchema,
  positionSchema,
} from './position.schemas.js';

/**
 * Справочник должностей управленческий (#1060): юридические справочники
 * удалены миграцией, `kind: 'legal'` остаётся только legacy-значением enum
 * в ответных схемах — в запросах он отклоняется.
 */

const POSITION_ID = '11111111-1111-4111-8111-111111111111';

describe('управленческая структура — единственная (#1060)', () => {
  it('создание: kind по умолчанию — management', () => {
    expect(createPositionSchema.parse({ name: 'Инженер' }).kind).toBe('management');
  });

  it('создание: legal отклоняется', () => {
    expect(createPositionSchema.safeParse({ name: 'Юрист', kind: 'legal' }).success).toBe(false);
  });

  it('список: kind по умолчанию — management, legal отклоняется', () => {
    expect(positionListQuerySchema.parse({}).kind).toBe('management');
    expect(positionListQuerySchema.safeParse({ kind: 'legal' }).success).toBe(false);
  });

  it('ответ: legacy kind=legal ещё парсится (enum не сломан для старых данных)', () => {
    expect(
      positionSchema.parse({ id: POSITION_ID, name: 'ГИП', kind: 'legal', sortOrder: 0 }).kind,
    ).toBe('legal');
  });
});
