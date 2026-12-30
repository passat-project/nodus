import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { describeProjectsSchemas } from './projects-dashboard-builder.provider.js';

const KIND_ID = '00000000-0000-4000-8000-000000000104';
const REGULAR_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'emp@nodus.local',
  displayName: 'Инженер',
  permissions: [],
};

describe('projects-dashboard-specs: duration-показатели папок (#2070)', () => {
  it('определяет duration-показатели (pointer cf.duration и summary spentMinutes/cf.duration) в схеме BI', async () => {
    const cfDurId = '00000000-0000-4000-8000-000000000201';
    const indPtrId = '00000000-0000-4000-8000-000000000202';
    const indSumSpentId = '00000000-0000-4000-8000-000000000203';
    const indMaxCfId = '00000000-0000-4000-8000-000000000204';
    const prisma = {
      fieldDefinition: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: cfDurId, name: 'Длительность', type: 'duration', settings: {} },
          ]),
      },
      nodeKind: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: KIND_ID,
            name: 'Комплект',
            config: {
              indicators: [
                {
                  id: indPtrId,
                  name: 'Норма времени',
                  kind: 'pointer',
                  source: { kind: 'folder_tasks', extract: { kind: 'field', fieldId: cfDurId } },
                },
                {
                  id: indSumSpentId,
                  name: 'Факт задач',
                  kind: 'summary',
                  source: { kind: 'folder_tasks' },
                  aggregate: { fn: 'sum', field: 'spentMinutes' },
                },
                {
                  id: indMaxCfId,
                  name: 'Макс. длительность',
                  kind: 'summary',
                  source: { kind: 'folder_tasks' },
                  aggregate: { fn: 'max', field: `cf.${cfDurId}` },
                },
              ],
            },
          },
        ]),
      },
    } as unknown as PrismaService;
    const hydrator = { hiddenIndicatorIds: vi.fn().mockResolvedValue(new Set<string>()) };

    const schemas = await describeProjectsSchemas(prisma, REGULAR_USER, hydrator as never);
    const foldersSchema = schemas.find((s) => s.entity === 'folders')!;
    for (const id of [indPtrId, indSumSpentId, indMaxCfId]) {
      expect(foldersSchema.fields.find((f) => f.key === `ind.${id}`)).toMatchObject({
        valueKind: 'duration',
        groupable: false,
        aggregatable: true,
      });
    }
  });
});
