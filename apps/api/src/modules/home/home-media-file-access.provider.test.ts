import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../core/database/prisma.service.js';
import { HomeMediaFileAccessContributor } from './home-media-file-access.provider.js';

/** Юнит-тесты контрибьютора медиа-файлов Главной (`owner_scope = 'home'`, #1466, C10). */
describe('HomeMediaFileAccessContributor (#1466)', () => {
  it('пропускает чужие файлы (null) и открывает фото Главной любому сотруднику даже без флага reports', async () => {
    const prisma = {
      reportFile: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ fileId: 'file-home' }),
      },
    } as unknown as PrismaService;
    const contributor = new HomeMediaFileAccessContributor(prisma);

    expect(await contributor.check('other-file')).toBeNull();
    expect(await contributor.check('file-home')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
    });
  });
});
