import { describe, expect, it } from 'vitest';

import {
  createKbPageSchema,
  restoreKbRevisionSchema,
  updateKbPageSchema,
} from './kb-page.schemas.js';
import {
  createKbSpaceSchema,
  updateKbSpaceAccessSchema,
  updateKbSpaceSchema,
} from './kb-space.schemas.js';

describe('kb schemas (#1208)', () => {
  const projectId = '11111111-1111-4111-8111-111111111111';

  it('требует имя для корпоративной базы и projectId для проектной', () => {
    expect(createKbSpaceSchema.safeParse({ kind: 'corporate' }).success).toBe(false);
    expect(
      createKbSpaceSchema.safeParse({ kind: 'corporate', name: 'Руководство', projectId }).success,
    ).toBe(false);
    expect(createKbSpaceSchema.safeParse({ kind: 'project' }).success).toBe(false);
    expect(createKbSpaceSchema.safeParse({ kind: 'project', projectId }).success).toBe(true);
    expect(
      createKbSpaceSchema.safeParse({ kind: 'corporate', name: 'Руководство по Nodus' }).success,
    ).toBe(true);
  });

  it('не подставляет дефолты при частичном обновлении базы и страницы', () => {
    expect(updateKbSpaceSchema.parse({ name: 'Новое имя' })).toEqual({ name: 'Новое имя' });
    expect(updateKbPageSchema.parse({ isPinned: true })).toEqual({ isPinned: true });
  });

  it('запрещает создание папки в статусе draft', () => {
    expect(
      createKbPageSchema.safeParse({ kind: 'folder', title: 'Раздел', status: 'draft' }).success,
    ).toBe(false);
    expect(
      createKbPageSchema.safeParse({ kind: 'folder', title: 'Раздел', status: 'published' })
        .success,
    ).toBe(true);
    expect(
      createKbPageSchema.safeParse({ kind: 'page', title: 'Черновик', status: 'draft' }).success,
    ).toBe(true);
  });

  it('запрещает комбинацию readMode=restricted + editMode=all и валидирует restoreKbRevisionSchema (#1709)', () => {
    expect(
      createKbSpaceSchema.safeParse({
        kind: 'corporate',
        name: 'Закрытая база',
        readMode: 'restricted',
        editMode: 'all',
      }).success,
    ).toBe(false);
    expect(
      createKbSpaceSchema.safeParse({
        kind: 'corporate',
        name: 'Закрытая база',
        readMode: 'restricted',
        editMode: 'restricted',
      }).success,
    ).toBe(true);
    expect(
      updateKbSpaceAccessSchema.safeParse({
        readMode: 'restricted',
        editMode: 'all',
        rules: [],
      }).success,
    ).toBe(false);
    expect(
      updateKbSpaceAccessSchema.safeParse({
        readMode: 'all',
        editMode: 'all',
        rules: [],
      }).success,
    ).toBe(true);
    expect(restoreKbRevisionSchema.safeParse(undefined).success).toBe(true);
    expect(restoreKbRevisionSchema.safeParse({ expectedVersion: 3 }).success).toBe(true);
    expect(restoreKbRevisionSchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
  });
});
