import { describe, expect, it } from 'vitest';
import type { CustomFieldRef } from '@nodus/contracts';

import { mergeRefs } from './invite-dialog-refs.js';

describe('mergeRefs (#815)', () => {
  it('добавляет свежие ссылки и заменяет совпавшие по kind:id', () => {
    const base: CustomFieldRef[] = [
      { kind: 'user', id: 'u-1', name: 'Иван', avatarUrl: null, archived: false },
    ];
    const picked: CustomFieldRef[] = [
      { kind: 'user', id: 'u-1', name: 'Иван Петров', avatarUrl: null, archived: false },
      { kind: 'department', id: 'd-1', name: 'Проектный отдел', avatarUrl: null, archived: false },
    ];

    expect(mergeRefs(base, picked)).toEqual([
      expect.objectContaining({ kind: 'user', id: 'u-1', name: 'Иван Петров' }),
      expect.objectContaining({ kind: 'department', id: 'd-1' }),
    ]);
  });

  it('без выбранных ссылок возвращает прежние', () => {
    const base: CustomFieldRef[] = [
      { kind: 'user', id: 'u-1', name: 'Иван', avatarUrl: null, archived: false },
    ];
    expect(mergeRefs(base)).toEqual(base);
  });
});
