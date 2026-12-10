import { describe, expect, it } from 'vitest';

import {
  ANCESTOR_KEY_PREFIX,
  ancestorFieldKey,
  ancestorFieldKeySchema,
  ancestorKindIdOfKey,
  isAncestorFieldKey,
} from './ancestor-field-key.js';

const KIND_ID = '11111111-1111-4111-8111-111111111111';

describe('ancestor-field-key (#469)', () => {
  it('собирает и разбирает корректные ключи ancestor.<uuid>', () => {
    const key = ancestorFieldKey(KIND_ID);
    expect(key).toBe(`${ANCESTOR_KEY_PREFIX}${KIND_ID}`);
    expect(ancestorFieldKeySchema.safeParse(key).success).toBe(true);
    expect(ancestorKindIdOfKey(key)).toBe(KIND_ID);
    expect(isAncestorFieldKey(key)).toBe(true);
  });

  it('отклоняет невалидные и чужие префиксы', () => {
    expect(ancestorKindIdOfKey('ancestor.not-a-uuid')).toBeNull();
    expect(ancestorKindIdOfKey(`cf.${KIND_ID}`)).toBeNull();
    expect(ancestorKindIdOfKey(`ind.${KIND_ID}`)).toBeNull();
    expect(isAncestorFieldKey('ancestor.')).toBe(false);
    expect(ancestorFieldKeySchema.safeParse('ancestor.123').success).toBe(false);
  });
});
