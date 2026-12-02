import { describe, expect, it, vi } from 'vitest';

import { absencesKeys } from '../absences/absences-keys.js';
import { pushAbsenceKeys } from './absences-invalidation.js';
import type { KeyBatcher } from './invalidation-batcher.js';

function fakeBatcher() {
  const push = vi.fn();
  return { batcher: { push, flush: vi.fn(), dispose: vi.fn() } satisfies KeyBatcher, push };
}

describe('pushAbsenceKeys (#1097)', () => {
  it('любое событие отсутствий перечитывает окна, статусы, записи сотрудников и историю без scope', () => {
    for (const type of ['absence.created', 'absence.updated', 'absence.deleted']) {
      const { batcher, push } = fakeBatcher();
      expect(pushAbsenceKeys(batcher, type)).toBe(true);
      expect(push).toHaveBeenCalledTimes(4);
      expect(push).toHaveBeenCalledWith(absencesKeys.windows(), 'list');
      expect(push).toHaveBeenCalledWith(absencesKeys.current(), 'list');
      expect(push).toHaveBeenCalledWith(absencesKeys.employees(), 'list');
      expect(push).toHaveBeenCalledWith(absencesKeys.histories(), 'list');
      expect(push).not.toHaveBeenCalledWith(absencesKeys.scope(), 'list');
    }
  });

  it('чужое событие не трогает кэш и отдаётся роутеру дальше', () => {
    const { batcher, push } = fakeBatcher();
    expect(pushAbsenceKeys(batcher, 'task.updated')).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it('ключ статусов и ключи окон лежат под общим префиксом', () => {
    const prefix = absencesKeys.all;
    expect(absencesKeys.current().slice(0, prefix.length)).toEqual([...prefix]);
    expect(absencesKeys.window('2026-12-01', '2026-12-31').slice(0, prefix.length)).toEqual([
      ...prefix,
    ]);
  });
});
