import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { loadProjectAndFolderMeta } from './projects-dashboard-specs.provider.js';

const CF_PROJ_MULTI = '22222222-2222-4222-8222-222222222222';

describe('loadProjectAndFolderMeta (#1897)', () => {
  it('загружает settings.multiple и сортирует определения кастомных полей детерминированно', async () => {
    const prisma = {
      fieldDefinition: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: CF_PROJ_MULTI,
            name: 'Связанные проекты',
            type: 'project',
            settings: { multiple: true },
          },
        ]),
      },
      nodeKind: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;

    const meta = await loadProjectAndFolderMeta(prisma);
    expect(prisma.fieldDefinition.findMany).toHaveBeenCalledWith({
      select: { id: true, name: true, type: true, settings: true },
      orderBy: { sortOrder: 'asc' },
      take: 1000,
    });
    expect(meta.cfDefs.get(CF_PROJ_MULTI)?.settings).toEqual({ multiple: true });
  });
});
