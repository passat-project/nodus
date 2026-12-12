import { describe, expect, it } from 'vitest';
import { Permission, storageFileIdsBodySchema } from '@nodus/contracts';

import { PERMISSIONS_KEY } from '../../../core/decorators/require-permissions.decorator.js';
import { StorageAdminController } from './storage-admin.controller.js';

describe('StorageAdminController RBAC & validation (#1238)', () => {
  it('закрывает весь контроллер правом portal.settings.manage (I8)', () => {
    const required = Reflect.getMetadata(PERMISSIONS_KEY, StorageAdminController);
    expect(required).toEqual([Permission.PORTAL_SETTINGS_MANAGE]);
  });

  it('отклоняет пачку > 200 fileIds и пустую пачку по замороженной схеме', () => {
    const tooMany = Array.from(
      { length: 201 },
      (_, i) => `55000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    expect(storageFileIdsBodySchema.safeParse({ ids: tooMany }).success).toBe(false);
    expect(storageFileIdsBodySchema.safeParse({ ids: [] }).success).toBe(false);
    expect(storageFileIdsBodySchema.safeParse({ ids: [tooMany[0]] }).success).toBe(true);
  });
});
